// Run by the bash tool before a command that references stored secrets: fetches them from the Pi process with a
// one-time token and prints `export NAME='value'` lines for the shell to eval. Values never appear in the command.
import { connect } from 'node:net';

const [socketPath, token] = process.argv.slice(2);
if (!socketPath || !token) { process.stderr.write('secrets: missing socket or token\n'); process.exit(2); }
const chunks = [];
// Pi answers at once; never leave the user's command hanging if it does not.
setTimeout(() => { process.stderr.write('secrets: Pi did not answer within 10 s\n'); process.exit(1); }, 10_000).unref();
const socket = connect(socketPath, () => socket.end(token + '\n'));
socket.on('data', d => chunks.push(d));
socket.on('error', e => { process.stderr.write(`secrets: cannot reach Pi (${e.code ?? e.message})\n`); process.exit(1); });
socket.on('close', () => {
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.startsWith('OK\n')) { process.stderr.write(`secrets: ${text.replace(/^ERR\s*/, '').trim() || 'no answer'}\n`); process.exit(1); }
  process.stdout.write(text.slice(3));
});
