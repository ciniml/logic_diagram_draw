// 複数ファイルデザインのサンプル(alu.sv とセットで読み込む)
module alu_top (
  input  logic       clk,
  input  logic [3:0] a,
  input  logic [3:0] b,
  input  logic [1:0] op,
  output logic [3:0] result
);
  logic [3:0] y;

  alu #(.WIDTH(4)) alu0 (
    .a (a),
    .b (b),
    .op(op),
    .y (y)
  );

  always_ff @(posedge clk) result <= y;
endmodule
