import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { features } from '../config';
import models from '../src/models';
import { claim } from './shared/registration';

/** Provider (relay) management and the quick model picker. */
export default function(pi: ExtensionAPI) {
  if (!features.models || !claim(pi, 'models')) return;
  models(pi);
}
