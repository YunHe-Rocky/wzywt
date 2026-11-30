# 峡谷视觉素材

首页赛日海报使用 [matchday-swordsman.webp](matchday-swordsman.webp)。赛事大厅和首页图鉴入口使用蓝黄剑客插画 [club-duel.webp](club-duel.webp)，赛事房间使用峡谷场景 [arena.webp](arena.webp)。

## 页脚峡谷版画

[footer-canyon.webp](footer-canyon.webp) 取自本地插画 [yanwu-cover.webp](yanwu-cover.webp) 左侧的要塞、峡谷和河道。Sharp 从原图坐标 (12, 100) 裁出 870 × 300 像素，再缩至 812 × 280，转为灰度并压低对比度，以质量 72 编码为 WebP。公共页脚加载这张 23,378 字节的横幅。

## 赛日剑客海报

本地文件 `public/art/matchday-swordsman.webp` 为 2112 × 704 的 WebP，大小为 227,954 字节。使用内置 ImageGen 原创生成，再用 Sharp 以质量 88 编码。首页在蓝色留白区叠加可访问的 HTML 标题和按钮，登录页单独取人物近景。

<details>
<summary>最终生成提示词</summary>

Use case: stylized-concept. Create the finished edge-to-edge 3:1 wide key art for a premium Chinese mobile esports club's 5v5 matchday poster. Art only, absolutely no text, letters, logos, numbers, watermark, frames or interface elements. In the right half only: large, charismatic original young adult Chinese wuxia sword hero, high tied dark ponytail flowing in wind, short warm tangerine scarf sweeping along the bottom right, ivory layered modernized wuxia coat over rich midnight-blue clothing with restrained vermilion details. Alert confident face in three-quarter profile looking toward the left. Portrait framing head through waist, the face near 72% from left and 34% from top, fully readable when cropped into a wide shallow banner. One single beautifully foreshortened sheathed sword carried diagonally at the waist. Premium hand-painted animation cels / screenprinted sports cover style, deliberate sharp silhouette, elegantly sculpted indigo shadow planes, subtle halftone and fine paper ink texture. Strong side lighting and beautiful face anatomy. Background left 43% an uninterrupted saturated lapis cobalt (#3549cf) field with just delicate ink grain, designed for large white Chinese title overlay. Center and right background sparse oversized tangerine solar disc and powder-blue directional ink strokes plus tiny abstract palace-roof silhouettes. Very tight limited palette cobalt, midnight indigo, ivory, persimmon. Dynamic lateral composition. No gradients to dark black, no neon sci-fi, no particles, no crowds, no faux calligraphy. Print-quality illustrative craft with powerful graphic simplicity.

</details>

## 赛事大厅峡谷背景

`arena.webp` 为赛事大厅使用的本地峡谷背景，1984×793，127,484 字节。

以用户提供的 2D 王者峡谷地图为结构参考，沿用已确定的李白形象和深蓝游戏插画风格，使用内置 ImageGen 编辑，再以 Sharp 转换为 WebP。原始生成图保留在 Codex 生成目录。

当前构图：

- 人物落在右下角，站于敌方一塔附近、与道路连接的局部城墙上，背景随人物位置重新取景。
- 地图整体放大，地形延伸到画幅之外，不展示整张地图的方形外沿或模型底座。
- 人物、一塔附近道路及通往中路的地形为清晰区域；中路之外的其余地图逐步渐隐至深蓝底色。
- 左侧保留文字负空间；不添加天空、群山、远景城市或悬浮人物平台。
- 图片为游戏主题艺术化插画，不作为精确战术地图。手机和平板沿右侧裁切，保留人物。

用户地图附件：`codex-clipboard-52cca0c2-f868-44c4-8757-0da95eea2dc2.png`。游戏角色与场景元素归其权利人所有。

最终内置 ImageGen 提示词见 [arena-prompt.md](arena-prompt.md)。网站开场和页面动效仍由 SVG、Canvas 与 CSS 实现。
