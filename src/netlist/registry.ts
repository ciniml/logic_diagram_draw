/**
 * アプリ標準のインポータ登録。
 * 新形式対応時はここに register を 1 行足す。
 */

import { ImporterRegistry } from './importer';
import { yosysJsonImporter } from './importers/yosysJson';
import { GeneratorRegistry } from './generator';
import { yosysWasmGenerator } from './generators/yosysWasm';

export const createDefaultRegistry = (): ImporterRegistry => {
  const registry = new ImporterRegistry();
  registry.register(yosysJsonImporter);
  return registry;
};

export const createDefaultGenerators = (): GeneratorRegistry => {
  const registry = new GeneratorRegistry();
  registry.register(yosysWasmGenerator);
  return registry;
};
