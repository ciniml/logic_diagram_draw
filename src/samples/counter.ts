/**
 * 動作確認用サンプル: 4bit イネーブル付きカウンタの Yosys JSON。
 * (yosys: read_verilog counter.v; prep -top counter; write_json 相当の手書きデータ)
 */

export const sampleCounterJson = JSON.stringify({
  creator: 'Yosys (sample)',
  modules: {
    counter: {
      attributes: { top: '00000000000000000000000000000001' },
      ports: {
        clk: { direction: 'input', bits: [2] },
        en: { direction: 'input', bits: [3] },
        count: { direction: 'output', bits: [4, 5, 6, 7] },
      },
      cells: {
        '$add$counter.v:10$1': {
          type: '$add',
          port_directions: { A: 'input', B: 'input', Y: 'output' },
          connections: {
            A: [4, 5, 6, 7],
            B: ['1', '0', '0', '0'],
            Y: [8, 9, 10, 11],
          },
        },
        '$mux$counter.v:10$2': {
          type: '$mux',
          port_directions: { A: 'input', B: 'input', S: 'input', Y: 'output' },
          connections: {
            A: [4, 5, 6, 7],
            B: [8, 9, 10, 11],
            S: [3],
            Y: [12, 13, 14, 15],
          },
        },
        '$dff$counter.v:8$3': {
          type: '$dff',
          port_directions: { CLK: 'input', D: 'input', Q: 'output' },
          connections: {
            CLK: [2],
            D: [12, 13, 14, 15],
            Q: [4, 5, 6, 7],
          },
        },
      },
      netnames: {
        clk: { bits: [2] },
        en: { bits: [3] },
        count: { bits: [4, 5, 6, 7] },
        next_count: { bits: [8, 9, 10, 11] },
        count_d: { bits: [12, 13, 14, 15] },
      },
    },
  },
});
