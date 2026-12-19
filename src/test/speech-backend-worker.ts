import { parentPort } from 'node:worker_threads';

if (!parentPort) throw new Error('Speech backend fixture requires a parent port.');
const port = parentPort;
let text = '';

interface Request {
  type: string;
  id?: number;
  directory?: string;
  samples?: Float32Array;
}

port.on('message', (request: Request) => {
  if (request.type === 'load') {
    if (request.directory === 'not-loaded') {
      port.postMessage({ type: 'error', id: request.id, message: 'load failed' });
      return;
    }
    text = '';
    port.postMessage({ type: 'ready', id: request.id });
    return;
  }
  if (request.type === 'audio') {
    const samples = request.samples ?? new Float32Array();
    if (samples[0] === -1) throw new Error('fixture worker crashed');
    text += String(samples.length);
    port.postMessage({ type: 'partial', text });
    return;
  }
  if (request.type === 'finish') {
    port.postMessage({ type: 'final', id: request.id, text });
    return;
  }
  if (request.type === 'reset') {
    text = '';
    return;
  }
  if (request.type === 'dispose') port.close();
});
