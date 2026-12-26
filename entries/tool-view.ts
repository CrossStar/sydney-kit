import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { features } from '../config';
import compact from '../src/tools/compact';
import compactStyle from '../src/tools/compact-style';
import { claim } from './shared/registration';

export default function toolView(pi: ExtensionAPI) {
  if (!claim(pi, 'tool-view')) return;
  if (features.compact) compact(pi, features.compactStyle ? compactStyle(pi) : undefined);
}
