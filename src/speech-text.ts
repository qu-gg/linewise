/** Replace C0 controls and DEL with spaces without a control-character regex. */
export function replaceControlCharacters(value: string): string {
  let result = '';
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    result += code <= 0x1f || code === 0x7f ? ' ' : value[index];
  }
  return result;
}
