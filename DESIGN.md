---
name: 星球推演
description: Windows 桌面地图浏览器
colors:
  primary: "#175fb8"
  surface: "#ffffff"
  background: "#f3f6fb"
  selected: "#d8e9ff"
  text: "#263343"
  secondary: "#425368"
  muted: "#59697c"
  history: "#505bb0"
  edit: "#116e61"
rounded:
  panel: 20px
  tool: 14px
  toolbar: 28px
spacing:
  edge: 14px
  control: 40px
components:
  primary-button:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.surface}"
    rounded: "{rounded.toolbar}"
---

# 星球推演桌面界面

## Overview

默认进入地图时收起抽屉。地图与历史视图铺满窗口，左上角放搜索与工具，右上角切换工作区。编辑器为步骤栏和编辑面板单独预留空间。

## Colors

浅色模式使用浅灰蓝背景、白色浮层和蓝色选中态。深色模式用 #20252c 背景、#2c323b 浮层和 #a3c9ff 主色。保留用户保存的主题。界面颜色不覆盖气候图和地形图的色标。

## Typography

中文沿用 Atlas Hei。工具栏和专题项采用 14px，辅助文字采用 12 至 13px。标题横排，优先显示名称。

## Layout

桌面工具栏距离窗口边缘 14px。抽屉宽度最多 344px，打开时覆盖地图，保持视野。窄窗口压缩工具文字，低矮窗口允许编辑步骤滚动。

## Elevation & Depth

使用 material.css 的 --lift 区分地图与悬浮工具。面板内部用间距和选中底色分组。

## Components

专题、搜索、工具和档案共用抽屉。通过 aria-pressed 和 aria-selected 表达当前状态。Esc 收起抽屉，Ctrl+K 打开搜索。

## Do’s and Don’ts

保留键盘焦点轮廓和减弱动画偏好。避免整高装饰轨道、竖排大标题和无功能的刻度。
