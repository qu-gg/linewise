const backendNames = { off: 'Off', local: 'Local', mnemopi: 'Mnemopi' };
const scopeNames = {
  global: 'global',
  'per-project': 'per-project',
  'per-project-tagged': 'per-project tagged',
};

function backendName(value) {
  return backendNames[value] ?? value;
}

function backendParts(memory) {
  if (memory.requested === memory.effective) return [];
  return [
    `requested ${backendName(memory.requested)}`,
    `effective ${backendName(memory.effective)}`,
  ];
}

function scopeParts(memory) {
  return memory.scope ? [scopeNames[memory.scope] ?? memory.scope] : [];
}

function autoParts(memory) {
  const parts = [];
  if (memory.autoRecall !== undefined)
    parts.push(`auto-recall ${memory.autoRecall ? 'on' : 'off'}`);
  if (memory.autoRetain !== undefined)
    parts.push(`auto-retain ${memory.autoRetain ? 'on' : 'off'}`);
  return parts;
}

export function memoryLabel(memory) {
  return memory?.available ? (backendNames[memory.requested] ?? 'Unknown') : 'Unavailable';
}

export function memoryStatus(memory) {
  return `Memory: ${memoryLabel(memory)}`;
}

export function memoryDetail(memory) {
  if (!memory?.available) return 'OMP memory is unavailable for this session';
  return [
    memoryStatus(memory),
    ...backendParts(memory),
    ...scopeParts(memory),
    ...autoParts(memory),
  ].join(' · ');
}
