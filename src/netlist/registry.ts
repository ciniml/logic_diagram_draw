/**
 * アプリ標準のインポータ登録。
 * 新形式対応時はここに register を 1 行足す。
 */

import { ImporterRegistry } from './importer';
import { yosysJsonImporter } from './importers/yosysJson';

export const createDefaultRegistry = (): ImporterRegistry => {
  const registry = new ImporterRegistry();
  registry.register(yosysJsonImporter);
  return registry;
};
