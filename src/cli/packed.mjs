/**
 * 単一バイナリ配布用エントリ(Bun 専用): `bun build --compile src/cli/packed.mjs`
 *
 * @yowasp/yosys の wasm/tar 資産(約 52MB)は bundle.js の import.meta.url
 * 相対で解決されるため、コンパイル後の仮想 FS($bunfs)ではそのままでは
 * 見つからない。ここで資産をバイナリへ埋め込み、初回起動時にユーザーの
 * キャッシュディレクトリへ展開して、展開先の bundle.js を import する。
 * (埋め込みファイルは copyFileSync 不可のため readFileSync + writeFileSync)
 *
 * 型検査対象外の plain JS(import 属性 `with { type: 'file' }` は Bun 固有)。
 */
import yosysPkgJson from '../../node_modules/@yowasp/yosys/package.json' with { type: 'file' };
import bundleJs from '../../node_modules/@yowasp/yosys/gen/bundle.js' with { type: 'file' };
import core1 from '../../node_modules/@yowasp/yosys/gen/yosys.core.wasm' with { type: 'file' };
import core2 from '../../node_modules/@yowasp/yosys/gen/yosys.core2.wasm' with { type: 'file' };
import core3 from '../../node_modules/@yowasp/yosys/gen/yosys.core3.wasm' with { type: 'file' };
import core4 from '../../node_modules/@yowasp/yosys/gen/yosys.core4.wasm' with { type: 'file' };
import res0 from '../../node_modules/@yowasp/yosys/gen/yosys-resources.0.tar' with { type: 'file' };
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const extractYowasp = () => {
  const version = JSON.parse(readFileSync(yosysPkgJson, 'utf8')).version;
  const dir = join(homedir(), '.cache', 'logic-diagram-cli', `yowasp-yosys-${version}`);
  const marker = join(dir, '.complete');
  if (!existsSync(marker)) {
    mkdirSync(dir, { recursive: true });
    const files = {
      'bundle.js': bundleJs,
      'yosys.core.wasm': core1,
      'yosys.core2.wasm': core2,
      'yosys.core3.wasm': core3,
      'yosys.core4.wasm': core4,
      'yosys-resources.0.tar': res0,
    };
    for (const [name, src] of Object.entries(files)) {
      writeFileSync(join(dir, name), readFileSync(src));
    }
    writeFileSync(marker, '');
  }
  return dir;
};

globalThis.__loadYowaspYosys = () =>
  import(pathToFileURL(join(extractYowasp(), 'bundle.js')).href);

await import('./runtimeShim.ts');
const { runCli } = await import('./main.ts');
runCli(process.argv.slice(2)).catch((e) => {
  process.stderr.write(`エラー: ${e.message}\n`);
  process.exit(1);
});
