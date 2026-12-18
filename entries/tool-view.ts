import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { features } from '../config';
import compact from '../src/tools/compact';
import compactStyle from '../src/tools/compact-style';
import writeSnapshot from '../src/tools/write-snapshot';
import { claim, deferLocalSnapshot } from './shared/registration';

export default function toolView(pi: ExtensionAPI) {
  if (!claim(pi, 'tool-view')) return;
  if (features.compact) compact(pi, features.compactStyle ? compactStyle(pi) : undefined);
  if (features.diff) deferLocalSnapshot(pi, () => writeSnapshot(pi));
}
