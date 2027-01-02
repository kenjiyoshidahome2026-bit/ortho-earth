// Rust の芯（ios/rust）への口。どれも GlobeView の描く糸から呼ぶ
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct Ortho Ortho;
typedef struct {
	double lon, lat, zoom, pitch, bearing;
} OrthoView;
typedef struct {
	double dpr, far_, thin, small_;
	uint64_t budget;
	uint32_t samples, aniso;
	int32_t roads;
	uint32_t most;
	bool lean, trim, ease, signs;
} OrthoTune;
/// 字を絵にする口。書けたら、戻る前に sink を付けて ortho_inked を呼ぶ（裏の糸から来る）
typedef void (*OrthoDraw)(const char *_Nonnull text, float px, bool bold, float halo, void *_Nullable sink);
/// data＝1 画素 2 バイト（字の濃さ・縁取りの濃さ）。写し取るので、戻ったら捨ててよい
void ortho_inked(void *_Nullable sink, uint32_t w, uint32_t h, float width, const uint8_t *_Nonnull data);

Ortho *_Nullable ortho_create(void *_Nonnull layer, uint32_t w, uint32_t h, const char *_Nonnull sources, OrthoView view, OrthoTune tune, const char *_Nonnull lang, OrthoDraw _Nonnull draw);
void ortho_destroy(Ortho *_Nullable at);
bool ortho_surface(Ortho *_Nonnull at, void *_Nullable layer, uint32_t w, uint32_t h);
/// 1＝描いた・0＝描く物が無い・-1＝失敗
int32_t ortho_frame(Ortho *_Nonnull at);
void ortho_gesture(Ortho *_Nonnull at, double x0, double y0, double x1, double y1, double scale, double turn, double tilt);
void ortho_held(Ortho *_Nonnull at, bool held);
void ortho_look(Ortho *_Nonnull at, OrthoView view);
void ortho_hot(Ortho *_Nonnull at, bool hot);
void ortho_fly(Ortho *_Nonnull at, OrthoView view);
/// 画面の点（画素）を押した。答えは、ortho_news の 2 の印の後に ortho_tapped（JSON）で
void ortho_tap(Ortho *_Nonnull at, double x, double y);
void ortho_untap(Ortho *_Nonnull at);
/// 前に聞いてから起きた事の和：1＝眺めが変わった・2＝押した答えが届いた・4＝飛び終えた・8＝重ねた物が変わった
int32_t ortho_news(Ortho *_Nonnull at);
size_t ortho_tapped(Ortho *_Nonnull at, char *_Nonnull to, size_t room);
/// 出典（改行で区切る）
size_t ortho_credits(Ortho *_Nonnull at, char *_Nonnull to, size_t room);
/// 数を to（5 つ分）へ書く。what＝0 眺め・1 地点 → 画面（経度・緯度・高さ。高さが NaN なら地面）・2 画面 → 地面
bool ortho_ask(Ortho *_Nonnull at, int32_t what, double a, double b, double c, double *_Nonnull to);
/// 現在地。accuracy が負＝分からなくなった・time＝1970 年からの秒
void ortho_here(Ortho *_Nonnull at, double lon, double lat, double accuracy, double time);
/// 向き（度・北が 0・時計回り）
void ortho_head(Ortho *_Nonnull at, double to);
/// 0＝追いかけない・1＝現在地を真ん中に・2＝向いている方を上に
void ortho_follow(Ortho *_Nonnull at, int32_t how);
int32_t ortho_following(Ortho *_Nonnull at);
/// 跡：0＝記録を止める・1＝記録する・2＝消す
void ortho_track(Ortho *_Nonnull at, int32_t what);
void ortho_track_file(Ortho *_Nonnull at, const char *_Nonnull path);
size_t ortho_gpx(Ortho *_Nonnull at, char *_Nonnull to, size_t room);
/// 範囲の保存。plan・go・drop が返すのは、失敗のわけの長さ（0＝受け付けた）。state・list は JSON
size_t ortho_save_plan(Ortho *_Nonnull at, const char *_Nonnull name, const char *_Nonnull id, char *_Nonnull to, size_t room);
size_t ortho_save_go(Ortho *_Nonnull at, char *_Nonnull to, size_t room);
size_t ortho_save_drop(Ortho *_Nonnull at, const char *_Nonnull id, char *_Nonnull to, size_t room);
void ortho_save_stop(Ortho *_Nonnull at);
size_t ortho_save_state(Ortho *_Nonnull at, char *_Nonnull to, size_t room);
size_t ortho_save_list(Ortho *_Nonnull at, char *_Nonnull to, size_t room);
/// 引いた地図に衛星の絵を使うか
void ortho_satellite(Ortho *_Nonnull at, bool on);
/// 太陽光と影。time＝1970 年からの秒（NAN＝今）
void ortho_sunlight(Ortho *_Nonnull at, bool on, double time);
/// データ（GeoJSON・GeoPBF）を重ねる。data が無ければ path のファイルを読む。data は写し取るので、戻ったら捨ててよい
void ortho_lay(Ortho *_Nonnull at, const char *_Nonnull name, const uint8_t *_Nullable data, size_t size, const char *_Nonnull path, const char *_Nonnull style);
/// what＝0 見せ方を替える・1 外す・2 全体が見える所へ飛ぶ。返すのは失敗のわけの長さ（0＝できた）
size_t ortho_layer(Ortho *_Nonnull at, int32_t what, const char *_Nonnull name, const char *_Nonnull style, char *_Nonnull to, size_t room);
/// 重ねた物の一覧（JSON・下から上の順）
size_t ortho_layers(Ortho *_Nonnull at, char *_Nonnull to, size_t room);
size_t ortho_stats(Ortho *_Nonnull at, bool memory, char *_Nonnull to, size_t room);
/// この糸で最後に起きた失敗の訳
size_t ortho_error(char *_Nonnull to, size_t room);
