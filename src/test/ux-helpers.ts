import assert from 'node:assert/strict';
import * as vscode from 'vscode';

type Api = Awaited<ReturnType<typeof import('../extension.js').activate>>;

export async function questionPrompt(api: Api, text = 'NATIVE_UX_QUESTION_FIXTURE') {
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    void api.request!({ v: 1, type: 'cancel' }).catch((error: unknown) => {
      console.error('Native UX fixture Stop failed.', error);
    });
  }, 20000);
  try {
    await api.request!({ v: 1, type: 'prompt', text });
    assert.equal(expired, false, 'Native UX question fixture exceeded its explicit test deadline.');
  } finally {
    clearTimeout(timer);
  }
}

export async function uxAppearance(theme: string, zoom: number) {
  const settings = [
    { section: 'workbench', key: 'colorTheme', value: theme },
    { section: 'window', key: 'zoomLevel', value: zoom },
  ].map((setting) => {
    const config = vscode.workspace.getConfiguration(setting.section);
    return { ...setting, config, previous: config.inspect(setting.key)?.globalValue };
  });
  const restore = async () => {
    for (const setting of settings)
      await setting.config.update(setting.key, setting.previous, vscode.ConfigurationTarget.Global);
  };
  try {
    for (const setting of settings)
      await setting.config.update(setting.key, setting.value, vscode.ConfigurationTarget.Global);
    return restore;
  } catch (error) {
    await restore();
    throw error;
  }
}
