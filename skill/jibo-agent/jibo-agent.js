'use strict';
// jibo-agent: Jibo's half of the assistant. Runs as its own skill, started at boot by the skill manager,
// talks to the brain over ws://127.0.0.1:8020/agent (the SSH tunnel). Protocol: brain/PROTOCOL.md.
// Old Electron/Node on the robot: no async/await, no optional chaining, no object spread.

var VERSION = '0.1.0';
var LED = { offline: [0.12, 0.05, 0], off: [0, 0, 0], listen: [0, 0.35, 1], think: [1, 0.55, 0], camera: [1, 1, 1], privacy: [0.25, 0, 0] };
// ponytail: guessed Jibo-frame look targets (x forward, y left, z up, metres). Calibrate on the robot.
var LOOK = { left: { x: 1, y: 1, z: 0.4 }, right: { x: 1, y: -1, z: 0.4 }, up: { x: 1, y: 0, z: 1.5 },
  down: { x: 1, y: 0, z: -0.3 }, center: { x: 1, y: 0, z: 0.4 } };

var lines = []; // last log lines, in memory only: read with agent._log() through the debugger
function log() { lines.push(new Date().toISOString().slice(11, 19) + ' ' + [].slice.call(arguments).join(' ')); lines = lines.slice(-100); console.log.apply(console, ['[jibo-agent]'].concat([].slice.call(arguments))); }
function safe(fn) { try { return fn(); } catch (e) { log('error', e && e.message); } }

// One utterance through Jibo's own listening (jetstream), which streams it to the brain's Whisper (brain/hub.js).
// afterWake: the turn jetstream already started after "Hey Jibo"; otherwise start a turn without the wake word.
// Resolves '' on silence or timeout.
var MAX_SPEECH_S = 12; // backstop: the brain ends a follow-up after 8 s and returns what it heard (hub.js followupMs)
function listenJetstream(jibo, timeoutMs, afterWake) {
  var js = jibo.jetstream;
  return new Promise(function (resolve) {
    var done = false, req = null;
    function finish(r) {
      if (done) return;
      // a newer "Hey Jibo" cut the old turn short: keep waiting for the new turn's text
      if (afterWake && r && (r.status === 'INTERRUPTED' || r.status === 'CANCELED')) return;
      done = true;
      clearTimeout(timer);
      safe(function () { js.events.globalTurnResult.off(finish); });
      resolve(r && r.status === 'SUCCEEDED' && r.result && r.result.asr ? r.result.asr.text || '' : '');
    }
    var timer = setTimeout(function () { finish(); if (req) safe(function () { req.cancel(); }); }, timeoutMs + MAX_SPEECH_S * 1000);
    if (afterWake) return js.events.globalTurnResult.on(finish);
    // never ignoreHJ: "Hey Jibo" must always get through, or he looks frozen
    Promise.resolve(js.startLocalTurn({ nluRules: ['launch'], sosTimeout: timeoutMs / 1000, maxSpeechTimeout: MAX_SPEECH_S }))
      .then(function (q) { req = q; return q.promise; })
      .then(finish, function (e) { log('local turn', e && e.message); finish(); });
  });
}

function createAgent(jibo, opts) {
  opts = opts || {};
  var WebSocket = opts.WebSocket || require('ws');
  var listen = opts.listen || function (ms, afterWake) { return listenJetstream(jibo, ms, afterWake); };
  var url = opts.url || process.env.JIBO_BRAIN_URL || 'ws://127.0.0.1:8020/agent';
  var arrivalDelayMs = opts.arrivalDelayMs || 1500; // face ID needs a moment after a face appears
  var TAP_MAX_MS = opts.tapMaxMs || 700, HOLD_MS = opts.holdMs || 3000; // touch timing: tune on the robot
  // moods & reflexes (tune on the robot)
  var OFFLINE_MS = opts.offlineMs || 10000;          // link down this long = "brain napping"
  var MOTOR_QUIET_MS = opts.motorQuietMs || 700, SETTLE_MS = opts.settleMs || 1500, TOUCH_QUIET_MS = opts.touchQuietMs || 1500;
  var HELD_MS = opts.heldMs || 50;                   // shaken or tilted this long = picked up
  var DARK = 0.005, NIGHT_VOLUME = 3;                 // lightingLevel below DARK twice in a row = night mode (a normally lit room in the evening reads ~0.02)
  var BODY_URL = opts.bodyUrl === undefined ? 'ws://127.0.0.1:8282/' : opts.bodyUrl; // body service: /imu and /axis_state
  var TILT_UP = Math.cos(15 * Math.PI / 180); // his own dancing tilts him up to 9 degrees (measured), so past 15 = someone did it

  var ws = null, connected = false, backoff = 1000, stopped = false;
  var turn = null, turnSeq = 0, queue = [], speaking = false, pendingEnd = null, listening = false;
  var confirming = null; // finish(ok, by) while Jibo waits for a confirmation
  var captureSeq = 0;    // the newest listen wins; older results are dropped
  var reaction = null;   // the instant reaction animation currently playing
  var faceTimer = null, ctxTimer = null, privacy = false, card = null, cardTimer = null, timers = {}, wakePos = null, lastEvent = {};

  function send(msg) { if (connected) safe(function () { ws.send(JSON.stringify(msg)); }); }
  // The ring's resting colour shows the mood: privacy (dim red) > offline (dim amber) > off. Night dims everything.
  function led(name) {
    if (name === 'off') name = privacy ? 'privacy' : offline ? 'offline' : 'off';
    var c = LED[name], k = night ? 0.3 : 1;
    safe(function () { jibo.expression.setLEDColor([c[0] * k, c[1] * k, c[2] * k]); });
  }

  // ---------- link ----------
  function connect() {
    if (stopped) return;
    ws = new WebSocket(url);
    ws.on('open', function () {
      connected = true; backoff = 1000;
      clearTimeout(offlineTimer); offlineTimer = null;
      if (offline) { offline = false; led('off'); react(REACT.done); }
      send({ type: 'hello', robot: 'jibo', version: VERSION, caps: ['asr', 'tts', 'screen', 'camera', 'body', 'led', 'touch'] });
      sendContext();
      log('connected to brain');
    });
    ws.on('message', function (raw) {
      var m; try { m = JSON.parse(raw); } catch (e) { return; }
      safe(function () { onMessage(m); });
    });
    ws.on('error', function (e) { log('link error', e.message); });
    ws.on('close', function () {
      var wasTurn = turn && connected;
      connected = false;
      if (wasTurn) { stopTurn(false); sayLocal("Sorry, I lost touch with my brain."); }
      if (!offlineTimer && !offline) {
        offlineTimer = setTimeout(function () { offlineTimer = null; offline = true; led('off'); react(REACT.sleepy); }, OFFLINE_MS);
      }
      if (!stopped) { setTimeout(connect, backoff); backoff = Math.min(backoff * 2, 30000); }
    });
  }

  // Who's speaking. verified = Jibo is highly confident in the voice AND sees that person's face right now.
  // The brain gives owner access only when verified; anything less is treated as known or guest.
  function idOf(p) { return p && p.idInfo && p.idInfo.accepted ? String(p.idInfo.id) : null; }
  // Who a visible face is, from FACE evidence only. Jibo's own person list is "fused": a voice alone can put an id on
  // any visible face, so a recording played next to someone would pass. Score 0-1: the enrolled owner ~0.7, strangers ~0.3.
  var FACE_MIN = 0.5, FACE_MARGIN = 0.2;
  function tsOf(x) { return x.ts ? x.ts[0] * 1e6 + x.ts[1] : 0; }
  function faceIdOf(entity) {
    var inputs = (entity.identity_inputs || []).filter(function (i) { return i.hypotheses && i.hypotheses.some(function (h) { return h.kind === 'face'; }); });
    if (!inputs.length) return null;
    var latest = inputs.sort(function (a, b) { return tsOf(b) - tsOf(a); })[0];
    var h = latest.hypotheses.filter(function (x) { return x.kind === 'face'; }).sort(function (a, b) { return b.confidence - a.confidence; });
    return h[0].confidence >= FACE_MIN && h[0].confidence - (h[1] ? h[1].confidence : 0) >= FACE_MARGIN ? String(h[0].name) : null;
  }
  var seenAt = {}; // person id -> last time Jibo's camera matched that face
  function presentIds() {
    var ids = [];
    safe(function () {
      jibo.lps.identity.getVisibleFaces().forEach(function (face) { var id = faceIdOf(face); if (id) ids.push(id); });
    });
    ids.forEach(function (id) { seenAt[id] = Date.now(); });
    return ids;
  }
  // ponytail: face counts if matched in the last 10 s; the camera often registers a face a couple of seconds late.
  function who() {
    var p = safe(function () { return jibo.lps.identity.getActiveSpeaker(); });
    var id = idOf(p), sure = !!(id && p.idInfo.highConfidence);
    presentIds();
    return { speaker: id, sure: sure, verified: sure && Date.now() - (seenAt[id] || 0) < 10000 };
  }
  // A well-known voice without its face yet: give the camera 2.5 s from the wake word. The time spent talking counts,
  // so most requests go straight out; without a face they simply don't get owner access.
  var wakeAt = 0;
  function whoSoon(cb) {
    var w = who();
    if (w.verified || !w.sure || Date.now() - wakeAt >= 2500) return cb(w);
    setTimeout(function () { whoSoon(cb); }, 250);
  }

  // Tell the brain when a recognized person comes into view (the brain decides whether to greet).
  var lastPresent = [];
  function checkArrivals() {
    var ids = presentIds();
    var arrived = ids.filter(function (id) { return lastPresent.indexOf(id) < 0; });
    lastPresent = ids;
    if (arrived.length) { event('person_arrived', { people: ids, arrived: arrived }); sendContext(); }
  }

  function sendContext() {
    if (privacy) return send({ type: 'context', privacy: true });
    var w = who();
    var level = safe(function () { return jibo.system.getBatteryLevel(); });
    send({ type: 'context', speaker: w.speaker, verified: w.verified, people: presentIds(),
      room: { light: safe(function () { return jibo.lps.lightingLevel; }) },
      battery: { level: typeof level === 'number' ? (level > 1 ? level / 100 : level) : null,
        plugged: !!safe(function () { return jibo.system.pluggedIn; }) },
      held: held, night: night, privacy: false });
  }

  function event(name, data, throttleMs) {
    if (privacy && name !== 'privacy_on' && name !== 'privacy_off') return;
    var now = Date.now();
    if (throttleMs && lastEvent[name] && now - lastEvent[name] < throttleMs) return;
    lastEvent[name] = now;
    send({ type: 'event', name: name, data: data || {} });
  }

  // ---------- speech ----------
  function enqueue(esml) { queue.push(esml); pump(); }
  function sayLocal(text) { enqueue(text); }
  function pump() {
    if (speaking) return;
    if (!queue.length) { if (pendingEnd) finishTurn(); else if (!turn) talking(false); return; }
    speaking = true;
    talking(true);
    led('off');
    var esml = queue.shift();
    if (typeof esml === 'function') return esml(function () { speaking = false; pump(); }); // queued step, e.g. a confirmation
    var pic = /<anim\b[^>]*cat='emoji'[^>]*filter='&\(([a-z-]+)\)'[^>]*\/>/.exec(esml);
    if (pic) { esml = esml.replace(pic[0], '').trim(); showPicture(pic[1]); }
    // With a picture up, his speech engine must not add its own picture for the same word, or blinks: they collide and blank the screen.
    var rules = picture ? { hotWords: false, beat: false, punctuation: false } : undefined;
    Promise.resolve(safe(function () { return jibo.embodied.speech.speak(esml, undefined, rules); }))
      .catch(function (e) { // one bad tag rejects the whole line: say the words without tags rather than nothing
        log('speak failed', e && e.message);
        var plain = esml.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
        if (plain && plain !== esml) return jibo.embodied.speech.speak(plain);
      })
      .catch(function (e) { log('plain speak failed', e && e.message); })
      .then(function () { speaking = false; pump(); });
  }

  // Jibo's attention modes stack: while one is held it wins, and letting go returns to the one below.
  function holdMode(mode) {
    var handle = null;
    return function (on) {
      if (on === undefined) return !!handle;
      if (on && !handle) {
        var mine = handle = {};
        Promise.resolve(safe(function () { return jibo.expression.pushAttentionMode(jibo.expression.AttentionMode[mode]); }))
          .then(function (h) { if (handle === mine) mine.h = h; else if (h) return h.release(); })
          .catch(function (e) { log('attention', mode, e && (e.message || e)); });
      } else if (!on && handle) {
        var h = handle.h;
        handle = null;
        if (h) safe(function () { h.release(); });
      }
    };
  }
  var nap = holdMode('NAP');           // privacy: head settled. This alone leaves his eye open: see fallAsleep
  var talking = holdMode('SPEAKING');  // stay on the person's face; don't chase his own voice
  function finishTurn() {
    var followup = pendingEnd && pendingEnd.followup, ignored = pendingEnd && pendingEnd.ignored;
    pendingEnd = null; turn = null;
    talking(false);
    led('off');
    releasePicture();
    if (followup && !privacy) capture(8000, false);
    else if (ignored) stopReaction(); // it was the TV: back to idle, no happy look
    else if (!picture) react(REACT.done);
  }

  // ---------- pictures ----------
  // Inside speech, a picture clip lasts under 2 s and his own blinks can end it. So the skill plays it: clips have a point
  // where they can be held, and it stays there until he has finished talking (at least 3 s, at most 15).
  var picture = null;
  function showPicture(term) {
    hidePicture(); stopReaction(); // a thinking animation still going would blank the picture
    var found = (safe(function () { return jibo.animDB.query({ categories: ['emoji'], includeMeta: [term], includeSomeMeta: [], excludeMeta: ['gravy'] }).matching; }) || []);
    var holds = found.filter(function (a) { return a.meta.holdSafeKF !== -1; });
    var drawn = holds.filter(function (a) { return a.meta.metaTerms.indexOf('hf') < 0; }); // 'hf' = a plain still; the others are animated
    var list = drawn.length ? drawn : holds.length ? holds : found;
    if (!list.length) return log('no picture', term);
    var anim = list[Math.floor(Math.random() * list.length)], mine = { at: Date.now() };
    picture = mine;
    (function play(tries) {
      whenScreenReady(function () { return lastStop.then(resetScreen); }).then(function () { return anim.createFromConfig({ cache: jibo.loader.activeCache, duration: 15 * 30, mutes: { AUDIO: true } }); })
        .then(function (pb) {
          if (!pb || picture !== mine) return;
          if (!mine.pb) mine.at = Date.now();
          mine.pb = pb;
          mine.heldAt = 0; liven(mine);
          return pb.play();
        })
        .catch(function (e) { log('picture failed', term, e && e.message); })
        .then(function (state) {
          if (picture !== mine) return;
          if (state === 'REJECTED' && tries < 5) return setTimeout(function () { if (picture === mine) play(tries + 1); }, 250); // another animation still has his eye
          if (anim.meta.holdSafeKF === -1 && state === 'STOPPED' && !mine.ending && Date.now() - mine.at < 15000) return play(0); // can't be held: play it again
          log('picture', anim.name, state, Date.now() - mine.at + 'ms', 'drawn after', mine.drawnMs + 'ms');
          picture = null;
        });
    })(0);
  }
  function releasePicture() { // let it play its ending
    var mine = picture;
    if (mine) setTimeout(function () {
      if (picture !== mine) return;
      var t = Date.now() - mine.heldAt, left = 0;
      if (mine.heldAt) { t %= REST_MS + MOVE_MS; left = Math.max(FADE_MS, t > REST_MS ? REST_MS + MOVE_MS - t : 0); } // finish the move and the sway first, so it doesn't jump
      mine.ending = Date.now() + left;
      setTimeout(function () {
        if (picture !== mine || !mine.pb) return;
        var ok = safe(function () { return mine.pb.keysAnimation.instance.resume() || true; });
        if (!ok) hidePicture();
      }, left);
    }, Math.max(0, (opts.pictureMs || 3000) - (Date.now() - mine.at)));
  }
  // A held clip is frozen at one frame. Every drawn clip builds itself, pauses, then folds away, so while it is held we run the
  // last part of its build back and forward again (the turtle ducks in and comes out). All of them, stills included, also sway.
  var REST_MS = 1200, MOVE_MS = 1500, FADE_MS = 300, BACK_TO = 0.4;
  function sway(mine) { // -1..1 twice over, starting and ending at 0
    if (!mine || !mine.heldAt) return { turn: 0, bob: 0 };
    var t = (Date.now() - mine.heldAt) / 1000, k = mine.ending ? Math.max(0, Math.min(1, (mine.ending - Date.now()) / FADE_MS)) : 1;
    return { turn: k * Math.sin(t * 2.4), bob: k * Math.sin(t * 3.7) };
  }
  function backTo(held, t) { // which frame to draw, t ms into the hold
    t = t % (REST_MS + MOVE_MS) - REST_MS;
    return t < 0 ? held : Math.round(held * (1 - (1 - BACK_TO) * Math.sin(Math.PI * t / MOVE_MS)));
  }
  function liven(mine) {
    var keys = mine.pb.keysAnimation, update = keys && keys.update, last = null, movedAt = 0, from = Date.now();
    if (!update) return;
    keys.update = function (time, dofs) {
      update.call(this, time, dofs);
      var now = Date.now(), drawn = this.layers.filter(function (l) { return l.instance; });
      if (mine.drawnMs === undefined && (drawn.length || time > 0.4)) mine.drawnMs = now - from;
      if (time !== last) { last = time; movedAt = now; if (!mine.ending) mine.heldAt = 0; return; }
      if (!mine.heldAt) { if (now - movedAt < 150 || mine.ending) return; mine.heldAt = now; }
      if (!drawn.length) return safe(function () { jibo.face.eye.eyeOverlay.display(time, dofs); }); // a still: his face skips redrawing while the pose is unchanged
      var s = sway(mine);
      drawn.forEach(function (l) {
        var c = l.instance;
        c.gotoAndStop(l.offset + backTo(Math.round((time - l.startTime) * c.framerate), now - mine.heldAt));
        if (!l.attach) { c.pivot.x = 640; c.pivot.y = 360; c.x = 640; c.y = 360 + 8 * s.bob; } // the screen is 1280 x 720
        c.rotation = 0.05 * s.turn;
      });
    };
  }
  // A clip stopped halfway leaves his eye hidden, and the next clip starts from that: black screen. So reset the screen first;
  // whatever plays next waits for screenReady.
  var screenReady = null; // a promise only while a reset is going on, so reactions are otherwise instant
  function whenScreenReady(fn) { return screenReady ? screenReady.then(fn) : Promise.resolve(safe(fn)); }
  function resetScreen() {
    return Promise.resolve(safe(function () { return jibo.expression.centerRobot({ requestor: 'AnimDB', dofs: jibo.expression.dofs.SCREEN, centerGlobally: false }); })).catch(function () {});
  }
  function hidePicture() {
    var mine = picture;
    picture = null;
    if (!mine || !mine.pb) return;
    var reset = screenReady = Promise.resolve(safe(function () { return mine.pb.stop(); })).catch(function () {}).then(resetScreen)
      .then(function () { if (screenReady === reset) screenReady = null; });
  }
  // Jibo's overlay layer (still pictures, some props) has a wrong home pose on this robot: 'centered' came out 386 px too low,
  // 8% too wide and half as tall, the same at every moment. Measure the home pose once and take it out of every frame.
  function fixOverlay() {
    var eye = safe(function () { return jibo.face.eye; }), X = 'overlay_textureSubRootBn_t', Y = X + '_2';
    if (!eye || !eye.eyeOverlay) return;
    return jibo.expression.centerRobot({ requestor: 'AnimDB', dofs: jibo.expression.dofs.OVERLAY, centerGlobally: false })
      .then(function () { return new Promise(function (r) { setTimeout(r, 1000); }); })
      .then(function () {
        var v = eye._currentDofValues, x = v[X], y = v[Y], display = eye.eyeOverlay.display, HALF = 0.0305; // the layer is 600 px square
        var sx = HALF / v.overlay_vertexJoint3_t, sy = HALF / v.overlay_vertexJoint3_t_2;
        if (!(sx > 0.2 && sx < 5 && sy > 0.2 && sy < 5)) return log('overlay home pose unreadable', sx, sy);
        eye.eyeOverlay.display = function (t, dofs) {
          var d = {}; d[X] = dofs[X] - x; d[Y] = dofs[Y] - y;
          for (var i = 1; i < 10; i++) { var k = 'overlay_vertexJoint' + i + '_t'; d[k] = dofs[k] * sx; d[k + '_2'] = dofs[k + '_2'] * sy; }
          var s = sway(picture);
          d[Y] += 0.0008 * s.bob;
          d.overlay_textureSubRootBn_r = (dofs.overlay_textureSubRootBn_r || 0) + 0.05 * s.turn;
          return display.call(this, t, Object.assign({}, dofs, d));
        };
        log('overlay fixed', x.toFixed(4), y.toFixed(4), sx.toFixed(2), sy.toFixed(2));
      });
  }

  // ---------- instant reactions (on the robot, no box round trip) ----------
  // Real, silent animations from Jibo's animDB, played with audio muted so they never talk over speech or the mic.
  var REACT = { sleepy: 'Idle_Drifting_02', startle: 'scared_00', whoa: 'surprised_02', wake: 'surprised_00', thinking: 'Thinking_00', huh: 'Curious_01', interrupted: 'surprised_01', done: 'eye_happy_00' };
  // Privacy mode: the stock falling-asleep clip with its yawn, then the closed, breathing eye on repeat until wakeUp.
  function fallAsleep() {
    nap(true);
    react('relaxed-aware-to-sleep', true, breathe);
  }
  function breathe() { // something in his own software can end the loop early: start it again
    if (nap()) react('Sleeping_Idle_01', false, function () { log('sleep loop ended'); setTimeout(breathe, 1000); }, undefined, 0);
  }
  function wakeUp() {
    if (!nap()) return;
    nap(false); stopReaction();
    lastStop.then(resetScreen); // stopping the clip leaves his eye closed; this opens it in ~0.15 s
  }
  function react(name, withSound, next, speed, loops) { // next: called if it played to the end; loops 0 = repeat until stopped
    if (nap() && !/sleep/i.test(name)) return; // nothing else may open his eye in privacy mode
    stopReaction(); hidePicture();
    var anim = safe(function () { return jibo.animDB.getAnimByName(name); });
    if (!anim) return log('no animation', name);
    if (speed && anim.meta) anim.meta.speed = [speed, speed]; // he only allows the speeds listed here
    var mine = {};
    reaction = mine;
    var config = { cache: jibo.loader.activeCache, speed: speed || undefined, mutes: { AUDIO: !withSound } }; // speed 0 would freeze him
    if (loops !== undefined) config.loops = loops;
    var load = whenScreenReady(function () { return anim.createFromConfig(config); })
      .then(function (pb) {
        if (!pb) return null;
        if (reaction !== mine) return Promise.resolve(safe(function () { return pb.stop(); })).catch(function () {}).then(function () { return null; });
        mine.pb = pb;
        return pb;
      });
    mine.load = load.catch(function () {});
    load.then(function (pb) { if (pb) return pb.play(); })
      .catch(function (e) { log('reaction failed', name, e && e.message); })
      .then(function () { if (reaction === mine) { reaction = null; if (next) next(); } });
  }
  var lastPick = {};
  function pick(list) { // a random one, never the same twice in a row
    var left = list.filter(function (x) { return x !== lastPick[list[0]]; });
    return (lastPick[list[0]] = left[Math.floor(Math.random() * left.length)]);
  }
  var lastStop = Promise.resolve();
  function stopReaction() {
    var r = reaction;
    reaction = null;
    if (r && r.pb) lastStop = Promise.resolve(safe(function () { return r.pb.stop(); })).catch(function () {});
    else if (r && r.load) lastStop = r.load;
    if (humPb) safe(function () { humPb.stop(); });
  }

  function stopTurn(notify) {
    if (turn && notify) send({ type: 'cancel', turn: turn });
    turn = null; queue = []; pendingEnd = null;
    talking(false);
    hidePicture();
    if (confirming) confirming(false, 'cancelled');
    if (speaking) safe(function () { jibo.embodied.speech.stop(); });
  }

  // ---------- listening ----------
  function onWake() {
    if (privacy) { safe(function () { return jibo.embodied.listen.exitActiveMode(true); }); if (!speaking && !queue.length) sayLocal("I'm in privacy mode. Hold your hand on my head to wake me."); return; }
    wakeAt = Date.now();
    stopTurn(true);
    hideCard();
    react(REACT.wake);
    capture(15000, true); // his own action system turns him toward the voice and then the face (HJOrient)
  }

  // retry: after "Hey Jibo", silence gets a puzzled "Sorry?" and one more try. A follow-up that gets
  // no reply just ends quietly (the person was done).
  function capture(timeoutMs, retry) {
    if (listening && !retry) return; // a fresh wake word (retry) always takes over
    listening = true;
    var mine = ++captureSeq;
    led('listen');
    if (!retry) turnToVoice(mine);
    listen(timeoutMs, retry).then(function (text) {
      if (mine !== captureSeq) return;
      listening = false;
      led('off');
      text = String(text || '').trim();
      if (!text && retry && !privacy) {
        enqueue("<anim name='" + REACT.huh + "' nonBlocking='true'/> Sorry?");
        queue.push(function (done) { done(); capture(8000, false); });
        return pump();
      }
      handleText(text, !retry);
    }, function (e) { if (mine !== captureSeq) return; listening = false; led('off'); log('listen failed', e && e.message); });
  }

  // "Hey Jibo" turns him by itself (HJOrient); a follow-up has no wake word, so we watch his microphones' direction while he listens.
  // Strength measured on him: quiet room 0.01-0.03, a spoken follow-up 0.16. It fades slowly, so only a rising one is new.
  function turnToVoice(mine) {
    var last = 1, timer = setInterval(function () {
      if (mine !== captureSeq || !listening) return clearInterval(timer);
      var a = safe(function () { return jibo.lps.getClosestAudibleEntity(); }) || {}, c = a.confidence || 0, rising = c > last + 0.02;
      last = c;
      if (!rising || c < 0.08 || !a.position) return;
      var head = safe(function () { return jibo.expression.features.head.direction; });
      if (!head) return;
      clearInterval(timer);
      var off = Math.atan2(a.position.y, a.position.x) - Math.atan2(head.y, head.x);
      off = Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) * 180 / Math.PI;
      log('follow-up heard', Math.round(off) + ' degrees away, strength', c.toFixed(2));
      if (off > 20) look({ x: a.position.x, y: a.position.y, z: Math.max(0.4, a.position.z) }, 0);
    }, 100);
  }

  function handleText(text, followup) { // followup: heard without "Hey Jibo", so it may be the TV; the brain judges
    if (!text) return;
    if (localCommand(text.toLowerCase())) return;
    if (privacy) return;
    if (!connected) return enqueue("<anim name='" + REACT.sleepy + "' nonBlocking='true'/> My brain's napping right now. I can still tell you the time or change my volume.");
    turn = 'j' + (++turnSeq);
    var t = turn;
    led('think');
    react(REACT.thinking); // fills the gap until the first sentence arrives
    whoSoon(function (w) {
      if (turn !== t) return; // cancelled meanwhile
      sendContext();
      send({ type: 'utterance', turn: t, text: text, confidence: 1, speaker: w.speaker, verified: w.verified, followup: !!followup });
    });
  }

  // Handled on the robot, without the language model.
  function localCommand(t) {
    if (/\b(privacy (mode|on)|stop listening)\b/.test(t)) { privacyOn(); return true; }
    if (privacy) return true; // nothing should be heard at all; if something is, ignore it
    if (/\bremind/.test(t)) return false; // "cancel my reminder" is for the brain
    if (/^(stop|never mind|nevermind|cancel|be quiet|quiet|shush)\b/.test(t)) { stopTurn(true); hideCard(); return true; }
    if (/\b(louder|volume up|turn it up)\b/.test(t)) { setVolume(volume() + 2); sayLocal('Louder.'); return true; }
    if (/\b(quieter|softer|volume down|turn it down)\b/.test(t)) { setVolume(volume() - 2); sayLocal('Quieter.'); return true; }
    if (/\b(time left|how (much|long)\b.*\b(left|timer))\b/.test(t) && (Object.keys(timers).length || /\btimer/.test(t))) { timeLeft(); return true; }
    if (/\b(learn|remember) my face\b/.test(t)) { learnFace(); return true; }
    if (/\bwhat(?: time is it|'?s the time)(?: right)?(?: now)?[?.! ]*$/.test(t)) {
      sayLocal('It\'s ' + new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + '.');
      return true;
    }
    return false;
  }

  // Face enrollment on the robot, same calls as the stock introductions skill: show the camera
  // picture so the person can line up, make a face identity under the speaker's own voice ID, take 5 good snapshots.
  // Only for a voice Jibo already knows well.
  function learnFace() {
    var p = safe(function () { return jibo.lps.identity.getActiveSpeaker(); });
    var id = idOf(p);
    if (!id || !p.idInfo.highConfidence) return sayLocal("I don't know your voice well enough yet, so I can't learn your face.");
    enqueue("Okay. Put your face in the middle of the picture and look at me. I'll count to five.");
    queue.push(function (done) {
      var params = { name: id, kind: 'face' }, good = 0, tries = 0, misses = 0, picture = false, attention = null, giveUpAt = Date.now() + 120000;
      // these robot calls sometimes never call back
      function within(ms, start, next) {
        var called = false, t = setTimeout(function () { once('timeout'); }, ms);
        function once(a, b) { if (called) return; called = true; clearTimeout(t); next(a, b); }
        try { start(once); } catch (e) { log('face', e && e.message); once(e); }
      }
      function say(text) { safe(function () { jibo.embodied.speech.speak(text); }); }
      function viewfinder(on, next) {
        picture = on;
        within(3000, function (cb) {
          if (on) jibo.media.setViewfinder(true, { x: 0, y: 0, width: 1280, height: 720, camera: 0 }, cb);
          else jibo.media.setViewfinder(false, cb);
        }, next);
      }
      // Each request is one detect-and-save (~2.5 s). Keep the picture up so the person can stay lined up; the stock
      // skill hides it while shooting, so after 4 misses
      // swap (first real run: 3 good with the picture, 2 without; 10 misses in a row was the longest gap).
      function snap() {
        if (good >= 5 || Date.now() > giveUpAt) return finish();
        tries++;
        within(6000, function (cb) { jibo.ics.sendTrainingRequest(params, cb); }, function (err) {
          log('face snapshot', tries, 'picture=' + picture, err ? 'miss: ' + (err.message || JSON.stringify(err)) : 'GOOD');
          if (!err) { good++; misses = 0; if (good < 5) say(['One', 'Two', 'Three', 'Four'][good - 1] + '.'); }
          else if (++misses === 2) say("I can't see your face. Hold still, a little further back.");
          if (misses >= 4) {
            misses = 0;
            say(picture ? 'Keep looking right at me.' : 'Put your face in the middle of the picture.');
            return viewfinder(!picture, snap);
          }
          setTimeout(snap, opts.snapMs || 200);
        });
      }
      function finish() {
        viewfinder(false, function () {});
        if (attention) safe(function () { attention.release(); });
        led('off');
        log('face enrollment', 'good=' + good, 'tries=' + tries);
        queue.unshift(good >= 5 ? 'Got it. I know your face now.' : "I couldn't get a good look. Let's try again in a minute.");
        done();
      }
      led('camera');
      within(3000, function (cb) {
        jibo.expression.pushAttentionMode(jibo.expression.AttentionMode.OFF).then(function (h) { attention = h; cb(); }, function () { cb(); });
      }, function () {
        within(5000, function (cb) { jibo.ics.removeIdentity(params, cb); }, function () {
          within(5000, function (cb) { jibo.ics.createIdentity(params, cb); }, function () { viewfinder(true, snap); });
        });
      });
    });
    pump();
  }

  // Speech-to-text runs on the box, so in privacy mode no speech may be captured at all: Jibo's own "wake word only"
  // mode (the wake word is matched on the robot, no audio stream). That means only a head hold can end it.
  // The brain also refuses audio while privacy is on (server.js), and a restart comes back still private.
  var hjToken = null;
  function remember(on) { safe(function () { if (on) localStorage.setItem('privacy', '1'); else localStorage.removeItem('privacy'); }); }
  function privacyOn() {
    if (privacy) return;
    stopTurn(true); event('privacy_on'); privacy = true; remember(true); sendContext(); hideCard(); led('off');
    captureSeq++; listening = false;
    safe(function () { return jibo.jetstream.cancelAnyTurn(); });
    var token = hjToken = safe(function () { return jibo.jetstream.setHotwordMode(jibo.jetstream.types.HotwordListenMode.HJ_Only); });
    Promise.race([Promise.resolve(token ? token.activated : Promise.reject(new Error('no token'))),
      new Promise(function (_r, no) { setTimeout(no, 3000, new Error('timeout')); })]).then(function () {
      log('privacy: wake word only');
      return "Privacy mode is on. I won't listen or take pictures until you hold your hand on my head.";
    }, function (e) {
      log('privacy: could not stop listening', e && (e.message || e));
      return "I'm ignoring everything, but I couldn't switch off my listening. Please unplug me if you need privacy.";
    }).then(function (text) {
      if (!privacy || hjToken !== token) return;
      sayLocal(text);
      queue.push(function (done) { if (privacy) fallAsleep(); done(); }); // then close his eye
      pump();
    });
  }
  function privacyOff() {
    var token = hjToken;
    hjToken = null;
    if (token) Promise.resolve(safe(function () { return token.release(); })).then(null, function (e) { log('privacy: release failed', e && (e.message || e)); });
    wakeUp(); privacy = false; remember(false); event('privacy_off'); led('off'); sayLocal("I'm back."); sendContext();
  }

  // ---------- reflexes & moods ----------
  var offline = false, offlineTimer = null, night = false, darkCount = 0, dayVolume = null, lastStartle = 0;
  var held = false, heldTimer = null, lastWhoa = 0, bodyWs = {};
  function quietBody() { return !privacy && !speaking && !queue.length && !listening && !confirming; }

  function onLoudNoise() {
    event('loud_noise', {}, 60000);
    if (quietBody() && Date.now() - lastStartle > 20000) { lastStartle = Date.now(); react(REACT.startle); }
  }

  // Picked up / tipped: the body service's IMU stream ({acc, gyro, up: [x, y, z], moving}). Debounced so a bump isn't "held".
  // His own movements shake the sensor too, so shaking only counts while his motors have been still. (Its `moving` flag is
  // no use: it comes on 3 s late.) Standing still or talking reads gyro < 0.22 rad/s and acc within 0.2 of 9.65 m/s2.
  var motorAt = Infinity; // last time a motor turned; Infinity until the motor stream arrives = can't tell, ignore shaking
  var shakeAt = 0, shakes = [], trace = [];
  function size(v) { return v ? Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]) : null; }
  function onAxis(d) {
    var turning = ['pelvis', 'torso', 'neck'].some(function (a) { return d[a] && Math.abs(d[a].vel) > 0.05; });
    if (turning || motorAt === Infinity) motorAt = Date.now();
  }
  var LIFT_LINES = ['Whoa! That feels funny!', 'Whoa! Where are we going?', "Hey! I'm flying!", 'Ooh! That tickles my wires!', 'Whoa there! Hold on tight!',
    'Yikes! Please don\'t drop me!', 'Wheee! Do it again!', 'Whoa! The room is moving!', "Oh my! I'm taller now!", 'Hey! My feet! Oh wait, I don\'t have feet.',
    'Whoa! Are we going on an adventure?', 'Easy now! I get dizzy!', 'Ooh, what a view from up here!', 'Whoa! Is this an elevator?'];
  function onImu(d) {
    if (!d) return;
    var t = Date.now();
    var g = size(d.gyro) || 0, a = d.acc ? Math.abs(size(d.acc) - 9.65) : 0;
    trace = trace.slice(-39).concat(g.toFixed(1) + '/' + a.toFixed(1)); // last 2 s, to tune the limits on real lifts
    // A lift shakes him steadily; a hand landing on his head is one jolt (measured), felt before the touch is reported.
    // So: 4 shaken readings out of 6 (0.3 s), and never while he's being petted, unless he's really tipped.
    var petted = contact || t - touchedAt < TOUCH_QUIET_MS || (purring && purring === reaction);
    shakes = petted || t - motorAt <= MOTOR_QUIET_MS ? [] : shakes.slice(-5).concat(g > 0.3 || a > 0.4);
    var shaking = shakes.filter(Boolean).length >= 4;
    if (shaking) shakeAt = t;
    var now = !!(d.up && d.up[2] < TILT_UP) || shaking || (held && t - shakeAt < SETTLE_MS); // steady hands go quiet for a moment: not put down yet
    if (now === held) { clearTimeout(heldTimer); heldTimer = null; return; }
    if (heldTimer) return;
    heldTimer = setTimeout(function () {
      heldTimer = null;
      held = now;
      log(held ? 'picked up, gyro/acc: ' + trace.join(' ') : 'put down');
      event(held ? 'picked_up' : 'put_down');
      sendContext();
      if (!held || privacy) return;
      if (Date.now() - lastWhoa < 5000) return; // still the same lift: let him finish his line
      if (contact || (purring && purring === reaction)) return; // tipped while being petted: no chatter over the purring
      lastWhoa = Date.now();
      if (speaking || queue.length) stopTurn(true); // stop talking/dancing when lifted
      react(REACT.whoa); // his body starts before the voice is ready
      enqueue(pick(LIFT_LINES));
    }, HELD_MS);
  }
  function connectBody(path, onData) {
    if (stopped || !BODY_URL) return;
    safe(function () {
      var s = bodyWs[path] = new WebSocket(BODY_URL + path);
      s.on('message', function (raw) { var d; try { d = JSON.parse(String(raw)); } catch (e) { return; } onData(d); });
      s.on('error', function () {});
      s.on('close', function () { motorAt = Infinity; if (!stopped) setTimeout(connectBody, 60000, path, onData); });
    });
  }

  // Night mode: dark room → quieter voice (capped at NIGHT_VOLUME, restored in the morning) and a dimmer ring.
  function checkNight() {
    var l = safe(function () { return jibo.lps.lightingLevel; });
    if (typeof l !== 'number') return;
    darkCount = l < DARK ? darkCount + 1 : 0;
    var nowNight = darkCount >= 2;
    if (nowNight === night) return;
    night = nowNight;
    if (night) { dayVolume = volume(); if (dayVolume > NIGHT_VOLUME) setVolume(NIGHT_VOLUME); }
    else if (dayVolume !== null) { setVolume(dayVolume); dayVolume = null; }
    led('off');
    sendContext();
  }

  // ---------- touch: tap = interrupt, stroke = affection, hold = privacy ----------
  // A contact starts at touchOn and ends at touchOff. Stroke = more than one pad, or longer than a tap.
  var contact = null;
  function padsOf(x) { return Array.isArray(x) ? x : (x && (x.pads || x.touches)) || []; }
  function markPads(x) {
    padsOf(x).forEach(function (on, i) { if (on) contact.pads[i] = true; });
    if (Object.keys(contact.pads).length >= 2) purr();
  }
  // Petting, with the stock animations and rules: any touch = a purring lean to that side, the last pad alone = a tickle.
  // It never cuts him off, and never restarts one that's still going.
  // Measured: HeadTouch_*_02 twists him ~90 degrees to the side and back in 5.5 s; *_01 is a head wiggle, for when the hand stays.
  var TICKLES = ['Tickle_Head_01', 'Tickle_Head_02', 'Tickle_Head_03', 'Tickle_Head_04'];
  var purring = null, touchedAt = 0;
  var LEAN_SPEED = 1.5; // measured: full lean in ~2 s (was 3); at 2 he snaps back upright too hard
  function purr(pads, again) {
    pads = Object.keys(pads || (contact ? contact.pads : {})).map(Number);
    if (speaking || queue.length || listening || privacy || confirming || (contact && contact.held) || (purring && purring === reaction)) return;
    var right = pads.filter(function (p) { return p >= 3; }).length;
    var side = right * 2 === pads.length ? pick(['Left', 'Right']) : right * 2 > pads.length ? 'Right' : 'Left';
    var tickle = pads.length === 1 && pads[0] === 5;
    var name = tickle ? pick(TICKLES) : 'HeadTouch_' + side + (again ? '_01' : '_02');
    log('petting', pads.join(), name);
    // the leans have one fixed purr built in: mute it and hum() instead
    react(name, tickle, function () { log('petting done'); if (contact) purr(contact.pads, !again); }, tickle || again ? 0 : LEAN_SPEED);
    purring = reaction;
    if (purring && !tickle) { purring.hum = true; if (!humming) hum(); }
  }
  // His purr: the three sounds the owner picked, at random, one after another for as long as he leans. The last one plays out.
  var humming = false, humPb = null;
  function hum() {
    humming = !!(purring && purring === reaction && purring.hum);
    if (!humming) return;
    var anim = safe(function () { return jibo.animDB.getAnimByName('ei_purring_0' + pick([3, 4, 6])); });
    Promise.resolve(safe(function () { return anim.createFromConfig({ cache: jibo.loader.activeCache }); }))
      .then(function (pb) { if (pb && purring === reaction) { humPb = pb; return pb.play(); } })
      .catch(function (e) { log('purr failed', e && e.message); })
      .then(function () { humPb = null; setTimeout(hum, 100); });
  }
  function onTouchOn(x) {
    if (confirming) return confirming(true, 'touch');
    if (contact) return markPads(x);
    contact = { start: Date.now(), pads: {}, held: false };
    markPads(x);
    var mine = contact;
    if (!speaking && !queue.length) contact.purrTimer = setTimeout(function () { purr(); }, opts.petMs || 100); // long enough to see which side; a tap that stops him talking is not petting
    contact.holdTimer = setTimeout(function () {
      mine.held = true;
      stopReaction();
      if (privacy) privacyOff(); else privacyOn();
    }, HOLD_MS);
  }
  function onTouchOff() {
    if (!contact) return;
    var c = contact;
    contact = null;
    clearTimeout(c.holdTimer);
    clearTimeout(c.purrTimer);
    touchedAt = Date.now();
    if (c.held) return;
    var stroke = Object.keys(c.pads).length >= 2 || Date.now() - c.start > TAP_MAX_MS;
    event('head_touch', { kind: stroke ? 'stroke' : 'tap' }); // one per contact, no throttle needed
    var busy = speaking || queue.length;
    if (!stroke && busy) { stopTurn(true); hideCard(); react(REACT.interrupted); }
    else purr(c.pads); // lifted before the timer; does nothing if he's already purring
  }

  // ---------- body ----------
  function volume() { return safe(function () { return jibo.volume.currentVolume; }) || 5; }
  function setVolume(v) { safe(function () { jibo.volume.changeVolume('volumeToValue', Math.max(1, Math.min(10, Math.round(v)))); }); }

  function look(position, holdMs) {
    safe(function () {
      jibo.expression.pushAttentionMode(jibo.expression.AttentionMode.COMMAND).then(function (handle) {
        var release = function () { safe(function () { handle.release(); }); };
        return jibo.expression.acquireTarget({ position: position })
          .then(function (h) { return h.promise; })
          .then(function () { setTimeout(release, holdMs === undefined ? 5000 : holdMs); }, release); // then he's free to find the face
      }).catch(function (e) { log('look failed', e && e.message); });
    });
  }

  // Animations go through the speech engine as ESML: it already understands cat/filter/name and keeps order with speech.
  function animTag(m) {
    var attr = function (s) { return String(s).replace(/['<>&]/g, ''); };
    if (m.name) return "<anim name='" + attr(m.name) + "'/>";
    return "<anim cat='" + attr(m.category || 'happy') + "'" + (m.filter ? " filter='" + attr(m.filter) + "'" : '') + '/>';
  }

  // ---------- screen: lower-third cards, so the eye (Jibo's face) stays visible above ----------
  // ponytail: fixed panel at the bottom; text that doesn't fit is cut with "…". Tune CARD on the robot.
  var CARD = { x: 40, y: 430, w: 1200, h: 270, pad: 30 };
  function label(str, size, color, bold, width) {
    return new PIXI.Text(String(str), { fontFamily: 'Arial', fontSize: size, fill: color, fontWeight: bold ? 'bold' : 'normal',
      wordWrap: true, wordWrapWidth: width, lineHeight: Math.round(size * 1.3) });
  }
  function fit(t, maxH) { // drop words from the end until it fits
    while (t.height > maxH && t.text.length > 1) t.text = t.text.replace(/\s*\S+\s*…?$/, '') + '…';
  }
  function showCard(view, data) {
    hideCard();
    data = data || {};
    card = new PIXI.Container();
    var bg = new PIXI.Graphics();
    bg.beginFill(0x0b1020, 0.88); bg.drawRoundedRect(CARD.x, CARD.y, CARD.w, CARD.h, 28); bg.endFill();
    card.addChild(bg);
    var inner = CARD.w - 2 * CARD.pad, left = CARD.x + CARD.pad;
    var title = label(data.title || '', 52, 0xffffff, true, inner);
    title.x = left; title.y = CARD.y + 18;
    fit(title, 70);
    card.addChild(title);
    var top = CARD.y + 92, maxH = CARD.y + CARD.h - 16 - top;
    if (view === 'list' && data.items) {
      var items = data.items.slice(0, 6); // two columns of three
      if (data.items.length > 6) items[5] = '+' + (data.items.length - 5) + ' more';
      items.forEach(function (it, i) {
        var t = label('•  ' + it, 40, 0xd8e6ff, false, inner / 2 - 20);
        t.x = left + (i >= 3 ? inner / 2 : 0); t.y = top + (i % 3) * 54;
        fit(t, 52);
        card.addChild(t);
      });
    } else {
      var body = label(data.body || '', 40, 0xd8e6ff, false, inner);
      body.x = left; body.y = top;
      fit(body, maxH);
      card.addChild(body);
    }
    card.interactive = true;
    card.on('pointertap', function () { event('screen_tap', { view: view }); hideCard(); });
    jibo.face.stage.addChild(card);
    cardTimer = setTimeout(hideCard, view === 'timer' ? 60000 : 25000);
  }
  function hideCard() {
    clearTimeout(cardTimer);
    if (card) { var c = card; card = null; safe(function () { jibo.face.stage.removeChild(c); c.destroy({ children: true }); }); }
  }

  // ---------- timers (owned by the robot, so they survive a lost link) ----------
  // timers[id] = { handle, end (ms), label }. The timer card counts down live; it comes back for the last minute.
  var tickTimer = null;
  function mmss(ms) {
    var t = Math.max(0, Math.ceil(ms / 1000)), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, sec = t % 60;
    return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (sec < 10 ? '0' : '') + sec;
  }
  function soonest() {
    var ids = Object.keys(timers);
    return ids.length ? ids.map(function (id) { return timers[id]; }).sort(function (a, b) { return a.end - b.end; })[0] : null;
  }
  function timerTitle(t) { return t.label ? t.label + ' timer' : 'Timer'; }
  function showTimerCard(t) {
    showCard('timer', { title: timerTitle(t), body: mmss(t.end - Date.now()) });
    card.timer = t;
  }
  function tickTimers() {
    var t = soonest();
    if (!t) { clearInterval(tickTimer); tickTimer = null; return; }
    var left = t.end - Date.now();
    if (card && card.timer) { // live countdown on the card that's up
      var body = card.children[2];
      if (body) body.text = mmss(card.timer.end - Date.now());
    } else if (!card && left <= 60000 && !t.shownLastMinute && !privacy && !speaking && !queue.length && !listening) {
      t.shownLastMinute = true;
      showTimerCard(t);
    }
  }
  function setTimer(id, seconds, label) {
    cancelTimer(id);
    var t = { end: Date.now() + seconds * 1000, label: label, shownLastMinute: seconds <= 60 }; // don't re-pop a short one after a tap
    t.handle = setTimeout(function () {
      delete timers[id];
      if (card && card.timer === t) hideCard();
      enqueue("<anim cat='happy' nonBlocking='true'/> " + (label ? 'Your ' + label + ' timer is done!' : 'Your timer is done!'));
      event('timer_done', { id: id, label: label });
    }, seconds * 1000);
    timers[id] = t;
    showTimerCard(t);
    if (!tickTimer) tickTimer = setInterval(tickTimers, 1000);
  }
  function cancelTimer(id) {
    var t = timers[id];
    if (!t) return;
    clearTimeout(t.handle);
    delete timers[id];
    if (card && card.timer === t) hideCard();
  }
  function timeLeft() { // answered on the robot, no brain needed
    var ids = Object.keys(timers);
    if (!ids.length) return sayLocal("You don't have any timers running.");
    var parts = ids.map(function (id) { return timers[id]; }).sort(function (a, b) { return a.end - b.end; }).map(function (t) {
      var s = Math.max(0, Math.round((t.end - Date.now()) / 1000)), m = Math.floor(s / 60), sec = s % 60;
      var spoken = m ? m + (m === 1 ? ' minute' : ' minutes') + (sec && m < 5 ? ' and ' + sec + ' seconds' : '') : sec + ' seconds';
      return spoken + (t.label ? ' on the ' + t.label + ' timer' : '');
    });
    sayLocal(parts.join(', and ') + ' left.');
    showTimerCard(soonest());
  }

  // ---------- camera ----------
  function takePhoto(req) {
    if (privacy) return send({ type: 'photo', req: req, error: 'privacy mode' });
    led('camera');
    jibo.media.takePhoto(function (err, data) {
      if (err || !data) { led('off'); return send({ type: 'photo', req: req, error: String(err || 'no photo') }); }
      jibo.loader.load({ src: data.url, format: 'binary' }, function (e, buf) {
        led('off');
        if (e || !buf) return send({ type: 'photo', req: req, error: String(e || 'no data') });
        var bytes = Buffer.from(buf instanceof ArrayBuffer ? new Uint8Array(buf) : buf);
        send({ type: 'photo', req: req, jpeg: bytes.toString('base64') });
      });
    });
  }

  // ---------- confirmation for risky actions ----------
  // Queued behind whatever Jibo is saying. Yes = a head touch, or a spoken yes. Anything else, silence or
  // 10 s is a no. The robot reports what happened and who is there; the BOX decides whether it counts.
  function askConfirm(req, prompt) {
    if (privacy) return send({ type: 'confirm.result', req: req, ok: false, by: 'privacy' });
    queue.push(function (done) {
      var finished = false, timer = null;
      function finish(ok, by) {
        if (finished) return;
        finished = true; confirming = null; listening = false; captureSeq++; clearTimeout(timer); hideCard(); led('off');
        var w = who();
        send({ type: 'confirm.result', req: req, ok: ok, by: by, speaker: w.speaker, verified: w.verified, people: presentIds() });
        done();
      }
      confirming = finish;
      Promise.resolve(safe(function () { return jibo.embodied.speech.speak(String(prompt) + ' Touch my head or say yes.'); }))
        .catch(function () {})
        .then(function () {
          if (finished) return;
          showCard('status', { title: String(prompt), body: 'Touch my head or say yes' });
          timer = setTimeout(function () { finish(false, 'timeout'); }, 10000);
          led('listen');
          listening = true;
          listen(8000).then(function (text) {
            if (finished) return;
            listening = false;
            var t = String(text || '').toLowerCase().trim();
            if (/^(yes|yeah|yep|yup|sure|do it|confirm|go ahead|ok|okay)\b/.test(t)) finish(true, 'voice');
            else if (t) finish(false, 'voice'); // "no" or anything unclear
          }, function () { if (!finished) listening = false; });
        });
    });
    pump();
  }

  // ---------- battery: this unit's battery is OLD, so be cautious ----------
  // Its charge reading may be optimistic and it can die suddenly, so: say so when unplugged, warn early
  // (at 50 %), and no dancing on battery (big moves draw the most current).
  var BATTERY_WARN = 0.5, onBattery = false, lowWarned = false;
  function batteryLevel() {
    var l = safe(function () { return jibo.system.getBatteryLevel(); });
    return typeof l === 'number' ? (l > 1 ? l / 100 : l) : null;
  }
  function onUnplugged() {
    onBattery = true; lowWarned = false;
    event('unplugged');
    sayLocal("I'm on my battery now, and it's pretty old. Please plug me back in soon.");
  }
  function checkBattery() {
    if (!onBattery || lowWarned) return;
    var l = batteryLevel();
    if (l === null || l > BATTERY_WARN) return;
    lowWarned = true;
    event('battery_low', { level: l });
    sayLocal("My battery is getting low, and it's old, so I could switch off suddenly. Please plug me in.");
  }

  // ---------- messages from the brain ----------
  function onMessage(m) {
    var proactive = typeof m.turn === 'string' && m.turn.indexOf('proactive-') === 0;
    switch (m.type) {
      case 'say':
        if (m.turn === turn) stopReaction();
        if (privacy) return;
        if (proactive && !turn && !listening) turn = m.turn;
        if (m.turn === turn) enqueue(m.esml);
        break;
      case 'turn.end':
        if (m.turn === turn) { pendingEnd = { followup: !!m.followup, ignored: !!m.ignored }; pump(); }
        break;
      case 'screen':
        if (!privacy && (!m.turn || m.turn === turn)) showCard(m.view, m.data);
        break;
      case 'act':
        doAct(m);
        if (m.req) send({ type: 'result', req: m.req, ok: true });
        break;
      case 'reminder': // the brain keeps it and asks again until he could say it
        var free = !privacy && !turn && !listening && !speaking && !queue.length && !confirming;
        send({ type: 'result', req: m.req, ok: free });
        if (free) { showCard('status', { title: m.title, body: m.body }); enqueue(m.esml); }
        break;
      case 'photo.request': takePhoto(m.req); break;
      case 'confirm.request': askConfirm(m.req, m.prompt); break;
      case 'ping': send({ type: 'pong' }); break;
      case 'transcript': break;
      default: log('unknown message', m.type);
    }
  }

  function doAct(m) {
    if (m.action === 'look') {
      if (m.target === 'speaker') { if (wakePos) look(wakePos); }
      else if (LOOK[m.target]) look(LOOK[m.target]);
    } else if (m.action === 'anim') {
      if (privacy) return;
      stopReaction(); // the thinking animation would hold his eye while the performance needs it
      if (onBattery && /danc|jiboji|coin|dice|spin|body_/i.test((m.category || '') + (m.name || '') + (m.filter || ''))) {
        enqueue("I'd better not do that on my old battery. Plug me in and I will!");
      } else { enqueue(function (next) { hidePicture(); whenScreenReady(next); }); enqueue(animTag(m)); }
    }
    else if (m.action === 'volume') setVolume(1 + Number(m.level) * 9);
    else if (m.action === 'timer.set') setTimer(m.id, Number(m.seconds), m.label);
    else if (m.action === 'timer.cancel') cancelTimer(m.id);
  }

  // ---------- robot events ----------
  function start() {
    safe(function () { jibo.jetstream.events.hjHeard.on(onWake); });
    safe(function () { jibo.lps.identity.events.hjEvent.on(function (d) { wakePos = d && d.primary && d.primary.position || null; }); });
    // touchOff is in the SDK typings but unverified on the robot; without it, every touch acts as a tap
    var hasOff = safe(function () { jibo.system.events.touchOff.on(onTouchOff); return true; });
    if (!hasOff) log('no touchOff event: touches act as taps');
    safe(function () { jibo.system.events.touchOn.on(function (x) { onTouchOn(x); if (!hasOff) setTimeout(onTouchOff, 50); }); });
    safe(function () { jibo.system.events.touchChanged.on(function (x) { if (contact) markPads(x); }); });
    safe(function () { jibo.system.events.pluggedIn.on(function () { onBattery = false; event('plugged_in'); }); });
    safe(function () { jibo.system.events.unplugged.on(onUnplugged); });
    onBattery = safe(function () { return jibo.system.pluggedIn; }) === false;
    safe(function () { jibo.lps.detector.ambientAudioSpike.trigger.on(onLoudNoise); });
    connectBody('imu', onImu); connectBody('axis_state', onAxis);
    safe(function () { jibo.lps.identity.events.visibleFaceStarted.on(function () { setTimeout(checkArrivals, arrivalDelayMs); }); });
    ctxTimer = setInterval(tick, 30000);
    faceTimer = setInterval(presentIds, 1000); // keeps seenAt fresh for the owner check
    // Jibo's own head-touch action beeps on every touch, and after 1 s tries to switch to the idle skill. Touches are ours here.
    var stock = (safe(function () { return jibo.action._runtime.goalProviders; }) || []).filter(function (g) { return g.name === 'Head Touch Goal Provider'; });
    stock.forEach(function (g) { safe(function () { g.dispose(); }); });
    log('stock touch beeps off', stock.length);
    // Motors ignore every movement until they have found their home position; the stock "be" skill did this at start.
    Promise.resolve(safe(function () { return jibo.expression.indexRobot(); }))
      .then(function (r) { log('motors homed', typeof r === 'object' ? JSON.stringify(r) : r); }, function (e) { log('motor homing failed', e && (e.message || e)); })
      .then(fixOverlay).catch(function (e) { log('overlay fix failed', e && e.message); })
      .then(function () { // load the petting animations now, so the first touch doesn't wait for them
        return ['HeadTouch_Left_02', 'HeadTouch_Right_02', 'HeadTouch_Left_01', 'HeadTouch_Right_01', 'ei_purring_03', 'ei_purring_04', 'ei_purring_06'].concat(TICKLES).reduce(function (p, n) {
          return p.then(function () { return safe(function () { return jibo.animDB.getAnimByName(n).createFromConfig({ cache: jibo.loader.activeCache }); }); }).catch(function () {});
        }, Promise.resolve());
      });
    // Between conversations he looks toward sharp sounds (a finger snap), voices, movement and faces. The stock skill set this; with
    // nobody setting it, his attention stays OFF. Set before anything is held: it clears the stack.
    Promise.resolve(safe(function () { return jibo.expression.setAttentionMode(jibo.expression.AttentionMode.ATTRACTABLE); })).catch(function (e) { log('attention', e && (e.message || e)); });
    if (safe(function () { return localStorage.getItem('privacy'); })) privacyOn(); // before connecting: never report a false 'off'
    connect();
    log('started', VERSION);
  }

  function tick() { checkArrivals(); checkBattery(); checkNight(); sendContext(); }

  return {
    start: start,
    stop: function () {
      stopped = true; clearInterval(ctxTimer); clearInterval(faceTimer); hideCard();
      Object.keys(timers).forEach(cancelTimer); clearInterval(tickTimer);
      safe(function () { ws.close(); });
      Object.keys(bodyWs).forEach(function (k) { safe(function () { bodyWs[k].close(); }); });
      clearTimeout(offlineTimer); clearTimeout(heldTimer);
    },
    // for tests
    _say: enqueue, _act: doAct, _react: react, _release: releasePicture, _wake: onWake, _followup: function () { capture(8000, false); }, _checkBattery: function () { checkBattery(); }, _tick: tick, _imu: onImu, _axis: onAxis, _noise: onLoudNoise, _log: function () { return lines; }, _state: function () { return { turn: turn, privacy: privacy, connected: connected, queue: queue.length, offline: offline, night: night, held: held, listening: listening, speaking: speaking, nap: nap() }; },
  };
}

// Called from index.html once the Jibo runtime is up.
exports.init = function (be, jibo) { var a = createAgent(jibo); a.start(); return a; };
exports.createAgent = createAgent;
exports.listenJetstream = listenJetstream; // for tests
