import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { features } from '../config';
import secrets from '../src/secrets';
import { claim } from './shared/registration';

/** /secret and the secret tool: encrypted keys, injected into bash commands that reference $NAME. */
export default function(pi: ExtensionAPI) {
  if (!features.secrets || !claim(pi, 'secrets')) return;
  secrets(pi);
}
