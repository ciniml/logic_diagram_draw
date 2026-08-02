/**
 * Yosys `write_json` 形式のインポータ。
 * https://yosyshq.readthedocs.io/projects/yosys/en/latest/cmd/write_json.html
 */

import type {
  BitId,
  Cell,
  Module,
  ModulePort,
  Netlist,
  NetName,
  PortDirection,
} from '../model';
import { NetlistImportError, type ImportInput, type NetlistImporter } from '../importer';

interface YosysPort {
  direction: 'input' | 'output' | 'inout';
  bits: (number | string)[];
}

interface YosysCell {
  type: string;
  parameters?: Record<string, unknown>;
  attributes?: Record<string, unknown>;
  port_directions?: Record<string, 'input' | 'output' | 'inout'>;
  connections: Record<string, (number | string)[]>;
}

interface YosysNetname {
  bits: (number | string)[];
  attributes?: Record<string, unknown>;
}

interface YosysModule {
  attributes?: Record<string, unknown>;
  ports?: Record<string, YosysPort>;
  cells?: Record<string, YosysCell>;
  netnames?: Record<string, YosysNetname>;
}

interface YosysJson {
  creator?: string;
  modules?: Record<string, YosysModule>;
}

const toBits = (bits: (number | string)[]): BitId[] => bits;

/** Yosys の attribute は "00000000...0001" のような 2 進文字列のことがある */
const attrIsTrue = (value: unknown): boolean => {
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') return /1/.test(value);
  return false;
};

const convertModule = (name: string, mod: YosysModule): Module => {
  const ports: ModulePort[] = Object.entries(mod.ports ?? {}).map(([portName, p]) => ({
    name: portName,
    direction: p.direction,
    bits: toBits(p.bits),
  }));

  const cells: Cell[] = Object.entries(mod.cells ?? {}).map(([cellName, c]) => ({
    name: cellName,
    type: c.type,
    parameters: c.parameters,
    attributes: c.attributes,
    ports: Object.entries(c.connections).map(([portName, bits]) => ({
      name: portName,
      direction: (c.port_directions?.[portName] ?? 'unknown') as PortDirection,
      bits: toBits(bits),
    })),
  }));

  const netNames: NetName[] = Object.entries(mod.netnames ?? {}).map(([netName, n]) => ({
    name: netName,
    bits: toBits(n.bits),
  }));

  return { name, ports, cells, netNames, attributes: mod.attributes };
};

export const yosysJsonImporter: NetlistImporter = {
  id: 'yosys-json',
  displayName: 'Yosys JSON (write_json)',
  fileExtensions: ['json'],

  canImport({ fileName, content }: ImportInput): boolean {
    if (fileName && !fileName.toLowerCase().endsWith('.json')) return false;
    // 完全パースはせず、Yosys JSON らしさ("modules" キー)だけを見る
    return /"modules"\s*:/.test(content.slice(0, 4096)) || /"creator"\s*:\s*"Yosys/.test(content);
  },

  import({ content }: ImportInput): Netlist {
    let json: YosysJson;
    try {
      json = JSON.parse(content) as YosysJson;
    } catch (e) {
      throw new NetlistImportError(`invalid JSON: ${(e as Error).message}`, this.id);
    }
    if (!json.modules || typeof json.modules !== 'object') {
      throw new NetlistImportError('not a Yosys netlist: missing "modules"', this.id);
    }

    const modules: Record<string, Module> = {};
    let topModule: string | undefined;
    for (const [name, mod] of Object.entries(json.modules)) {
      modules[name] = convertModule(name, mod);
      if (attrIsTrue(mod.attributes?.top)) topModule = name;
    }
    // top 属性がなければ、他モジュールから参照されていないモジュールを探す
    if (!topModule) {
      const instantiated = new Set(
        Object.values(modules).flatMap((m) => m.cells.map((c) => c.type)),
      );
      topModule = Object.keys(modules).find((name) => !instantiated.has(name));
    }

    return { name: topModule, topModule, modules };
  },
};
