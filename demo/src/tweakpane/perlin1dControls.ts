import type { Perlin1DProcessed } from '@nleidman/particular';
import type { BindingApi } from '@tweakpane/core';
import type { FolderApi, Pane } from 'tweakpane';

export interface AddPerlin1DFolderOptions {
  title: string;
  expanded?: boolean;
}

/**
 * Reusable Tweakpane folder builder for any `Perlin1DProcessed` parameter block
 * (e.g. spawn rate noise, future opacity/size/wind noise).
 */
export function addPerlin1DFolder(
  parent: Pane | FolderApi,
  target: Perlin1DProcessed,
  options: AddPerlin1DFolderOptions,
): { folder: FolderApi; bindings: BindingApi[] } {
  const folder = parent.addFolder({
    title: options.title,
    expanded: options.expanded ?? false,
  });
  const bindings: BindingApi[] = [];

  bindings.push(
    folder.addBinding(target, 'strength', {
      min: 0,
      max: 1,
      step: 0.01,
      label: 'strength',
    }),
  );
  bindings.push(
    folder.addBinding(target, 'frequency', {
      min: 0.05,
      max: 5,
      step: 0.05,
      label: 'frequency (Hz)',
    }),
  );
  bindings.push(
    folder.addBinding(target, 'octaves', {
      options: { '1': 1, '2': 2, '3': 3 },
      label: 'octaves',
    }),
  );
  bindings.push(
    folder.addBinding(target, 'contrast', {
      min: 0.2,
      max: 4,
      step: 0.05,
      label: 'contrast',
    }),
  );
  bindings.push(
    folder.addBinding(target, 'bias', {
      min: -1,
      max: 1,
      step: 0.02,
      label: 'bias',
    }),
  );

  return { folder, bindings };
}
