// Manage who Jibo knows and what each level may do. Run on the box (as the jibo user):
//   node people.js list
//   node people.js add <jibo-person-id> <name> <guest|known|owner>   (ids appear in the brain log as "unenrolled person id")
//   node people.js remove <jibo-person-id>                           (also deletes what Jibo remembered about them)
//   node people.js tools                                              (each tool's minimum level)
//   node people.js allow <tool> <guest|known|owner|confirm>          (confirm = owner + a head touch or spoken yes on Jibo)
// Changes apply from the next conversation turn; no restart needed.
import { openMemory, LEVEL, LEVEL_NAME } from './memory.js';
import { TOOLS, levelOf } from './tools.js';

const memory = openMemory(process.env.MEMORY_DB ?? './memory.db');
const [cmd, a, b, c] = process.argv.slice(2);
const level = (name, allowed = ['guest', 'known', 'owner']) => {
  if (!allowed.includes(name)) { console.error(`level must be one of: ${allowed.join(', ')}`); process.exit(1); }
  return LEVEL[name];
};

switch (cmd) {
  case 'list':
    for (const p of memory.people()) console.log(`${LEVEL_NAME[p.level].padEnd(6)} ${p.name}  (id ${p.id})`);
    break;
  case 'add':
    if (!a || !b || !c) { console.error('usage: add <id> <name> <guest|known|owner>'); process.exit(1); }
    memory.addPerson(a, b, level(c));
    console.log(`${b} (id ${a}) is now ${c}`);
    break;
  case 'remove': {
    const { removed, facts } = memory.removePerson(a);
    console.log(removed ? `removed ${a} and ${facts} remembered facts` : `no person with id ${a}`);
    break;
  }
  case 'tools':
    for (const t of TOOLS) console.log(`${LEVEL_NAME[levelOf(memory, t.function.name)].padEnd(6)} ${t.function.name}`);
    break;
  case 'allow':
    if (!TOOLS.some((t) => t.function.name === a)) { console.error(`unknown tool ${a}; see: node people.js tools`); process.exit(1); }
    memory.setToolLevel(a, level(b, Object.keys(LEVEL)));
    console.log(`${a}: ${b} and above`);
    break;
  default:
    console.log('usage: node people.js list | add <id> <name> <level> | remove <id> | tools | allow <tool> <level|confirm>');
}
memory.close();
