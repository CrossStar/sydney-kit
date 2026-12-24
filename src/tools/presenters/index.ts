import { toolBase } from '../catalog';
import { nonEmptyLines } from '../utils';
import { listingPresenter, readPresenter } from './files';
import { shellPresenter } from './shell';
import type { Presenter, ToolPresentation } from './types';

export type { ToolPresentation } from './types';

// Pi built-in tools only. Other extensions' tools keep their own renderers or get the generic summary.
const presenters: Presenter[] = [readPresenter, shellPresenter, listingPresenter];

/** First matching presenter wins; undefined means the generic summary is used. */
export function present(name: string, args: any, result: any, output: string, cwd: string): ToolPresentation | undefined {
  const input = { name, base: toolBase(name), args, result, details: result?.details ?? {}, output, outputLines: nonEmptyLines(output), cwd };
  for (const presenter of presenters) {
    const presentation = presenter(input);
    if (presentation) return presentation;
  }
  return undefined;
}
