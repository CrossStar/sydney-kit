import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import registerInterface from './entries/interface';
import toolView from './entries/tool-view';
import modelsEntry from './entries/models';
import contextEntry from './entries/context';

/** Legacy combined entry. The package manifest loads the entries instead. */
export default async function sydneyKit(pi: ExtensionAPI) {
  await registerInterface(pi);
  toolView(pi);
  modelsEntry(pi);
  contextEntry(pi);
}
