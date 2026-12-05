// Lance en parallèle le serveur de salles (port 3000, rechargement auto) et Vite (port 5173).
import { spawn } from 'node:child_process';

const procs = [];
function run(name, color, cmd, args) {
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env: process.env, shell: process.platform === 'win32' });
  const tag = `\x1b[${color}m[${name}]\x1b[0m `;
  const pipe = (stream, out) => stream.on('data', (d) => out.write(d.toString().split('\n').filter(Boolean).map((l) => tag + l).join('\n') + '\n'));
  pipe(p.stdout, process.stdout); pipe(p.stderr, process.stderr);
  p.on('exit', (code) => { console.log(`${tag}terminé (code ${code})`); shutdown(code ?? 0); });
  procs.push(p);
}
let down = false;
function shutdown(code) {
  if (down) return;
  down = true;
  for (const p of procs) if (!p.killed) p.kill('SIGTERM');
  setTimeout(() => process.exit(code), 300);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

run('serveur', 36, process.execPath, ['--watch', 'server/index.js']);
run('vite', 35, process.execPath, ['node_modules/vite/bin/vite.js']);
console.log('\n  → Ouvrez http://localhost:5173 (le serveur WebSocket écoute sur :3000)\n');
