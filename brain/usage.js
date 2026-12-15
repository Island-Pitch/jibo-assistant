// Jibo's model usage, per day: node usage.js [days]   (reads MEMORY_DB, default ./memory.db)
// Counts and timings only; no prompt or reply text is ever stored.
import { openMemory } from './memory.js';

const mem = openMemory(process.env.MEMORY_DB ?? './memory.db');
console.table(mem.usageReport(process.argv[2] ?? 30));
mem.close();
