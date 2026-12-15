const std = @import("std");

pub fn build(b: *std.Build) void {
    const wasm_target = b.resolveTargetQuery(.{
        .cpu_arch = .wasm32,
        .os_tag = .freestanding,
    });

    const root_module = b.createModule(.{
        .root_source_file = b.path("src/main.zig"),
        .target = wasm_target,
        .optimize = .ReleaseFast,
    });

    const lib = b.addExecutable(.{
        .name = "cpu-engine",
        .root_module = root_module,
    });
    lib.entry = .disabled;
    lib.rdynamic = true;

    b.installArtifact(lib);

    // 禁手専用 thin wasm（#37 P1。メインスレッド用。forbidden.zig を唯一の真実とする2つ目の出力）
    const forbidden_module = b.createModule(.{
        .root_source_file = b.path("src/forbidden_wasm.zig"),
        .target = wasm_target,
        .optimize = .ReleaseFast,
    });
    const forbidden_lib = b.addExecutable(.{
        .name = "forbidden",
        .root_module = forbidden_module,
    });
    forbidden_lib.entry = .disabled;
    forbidden_lib.rdynamic = true;
    b.installArtifact(forbidden_lib);

    // 脅威分類専用 thin wasm（#37 P3 PR2。review/メイン用。vct.classifyThreat を唯一の真実とする3つ目の出力）
    //
    // 3つ目以降の thin wasm 追加チェックリスト:
    //   1. 依存は board + 真実関数の到達グラフのみ（Zig のデッドコード削除で thin に保つ）
    //   2. bitboard.global_bb に依存する関数（line_lookup 経由）を使うなら syncBitboard を export
    //   3. TS 側 loader は src/logic/cpu/wasm/loader.ts:loadWasmBuffer を再利用（DRY）
    const threat_module = b.createModule(.{
        .root_source_file = b.path("src/threat_wasm.zig"),
        .target = wasm_target,
        .optimize = .ReleaseFast,
    });
    const threat_lib = b.addExecutable(.{
        .name = "threat",
        .root_module = threat_module,
    });
    threat_lib.entry = .disabled;
    threat_lib.rdynamic = true;
    b.installArtifact(threat_lib);

    // Native test step (runs on host, not WASM)
    const native_target = b.resolveTargetQuery(.{});

    // 単体テストは既定で ReleaseSafe（最適化しつつ安全検査と Debug 用の整合 assert を残す）。
    // Debug だと実探索を含むテストが桁違いに遅い。`-Dtest-optimize=Debug` で従来どおりにも回せる。
    const test_optimize = b.option(
        std.builtin.OptimizeMode,
        "test-optimize",
        "Optimize mode for `zig build test` (default: ReleaseSafe)",
    ) orelse .ReleaseSafe;
    const unit_test_files = [_][]const u8{
        "budget.zig",
        "deadline.zig",
        "board.zig",
        "patterns.zig",
        "evaluate.zig",
        "jump_patterns.zig",
        "forbidden.zig",
        "threats.zig",
        "move_gen.zig",
        "move_order.zig",
        "position_eval.zig",
        "zobrist.zig",
        "tt.zig",
        "quiescence.zig",
        "minimax.zig",
        "search.zig",
        "vcf.zig",
        "vct.zig",
        "incremental_eval.zig",
        "scores.zig",
        "bitboard.zig",
        "line_lookup.zig",
        "line_potential.zig",
        "forced_win_tree.zig",
        "mise_vcf.zig",
        "prospect.zig",
        "dfpn.zig",
    };

    // 時間モードのゴールデン値 + 決定的モードの時計非依存テスト（bench-fixed-nodes §3）。
    // 実探索（hard 相当・最大 20 万ノード）を回すので ReleaseFast でビルドし、
    // pre-commit の高速性を保つため通常の `test` には含めず `zig build test-golden` で実行する
    // （lefthook の pre-push で走る）。
    const test_search_golden = b.addTest(.{
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/search_golden_test.zig"),
            .target = native_target,
            .optimize = .ReleaseFast,
        }),
    });

    const test_step = b.step("test", "Run unit tests");
    for (unit_test_files) |file| {
        const t = b.addTest(.{
            .root_module = b.createModule(.{
                .root_source_file = b.path(b.fmt("src/{s}", .{file})),
                .target = native_target,
                .optimize = test_optimize,
            }),
        });
        test_step.dependOn(&b.addRunArtifact(t).step);
    }

    // 重い統合テスト（実探索を伴う #22 詰み木検証）。pre-commit の高速性を保つため
    // 通常の `test` には含めず、`zig build test-slow` で実行する（ReleaseFast）。
    const test_vct_tree = b.addTest(.{
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/vct_tree_test.zig"),
            .target = native_target,
            .optimize = .ReleaseFast,
        }),
    });
    const test_slow_step = b.step("test-slow", "Run heavy integration tests (#22 forced-win tree)");
    test_slow_step.dependOn(&b.addRunArtifact(test_vct_tree).step);
    const test_dfpn_slow = b.addTest(.{
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/dfpn_slow_test.zig"),
            .target = native_target,
            .optimize = .ReleaseFast,
        }),
    });
    test_slow_step.dependOn(&b.addRunArtifact(test_dfpn_slow).step);

    // root 上位 K 手の真値化（review-multipv §3-2〜5）。実探索を回すので同じく ReleaseFast / test-golden。
    const test_search_exact_topk = b.addTest(.{
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/search_exact_topk_test.zig"),
            .target = native_target,
            .optimize = .ReleaseFast,
        }),
    });

    // 根の最善手の「自ら追い詰めに入る手」検証（opp-vct-walkin §5.6）。同じく ReleaseFast / test-golden。
    const test_search_walkin = b.addTest(.{
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/search_walkin_test.zig"),
            .target = native_target,
            .optimize = .ReleaseFast,
        }),
    });

    const test_golden_step = b.step("test-golden", "Run search golden / deterministic-mode tests (ReleaseFast, bench-fixed-nodes)");
    test_golden_step.dependOn(&b.addRunArtifact(test_search_golden).step);
    test_golden_step.dependOn(&b.addRunArtifact(test_search_exact_topk).step);
    test_golden_step.dependOn(&b.addRunArtifact(test_search_walkin).step);
}
