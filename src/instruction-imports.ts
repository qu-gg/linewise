const ESCAPE = '\uE000';

/** Prevent OMP's append-prompt @-import expansion from reading workspace-external files. */
export function escapeInstructionImports(text: string): string {
  return text.replace(/(^|[ \t])@(?=[./~A-Za-z0-9_-])/gm, `$1${ESCAPE}`);
}

/** Restore escaped @-import tokens after OMP has composed the prompt. */
export function restoreInstructionImports(text: string): string {
  return text.replaceAll(ESCAPE, '@');
}
