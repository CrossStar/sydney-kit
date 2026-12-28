import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { features } from '../config';
import contextCommand from '../src/context';
import { claim } from './shared/registration';

/** /context: what occupies the model context, by category. */
export default function(pi: ExtensionAPI) {
  if (!features.context || !claim(pi, 'context')) return;
  contextCommand(pi);
}
