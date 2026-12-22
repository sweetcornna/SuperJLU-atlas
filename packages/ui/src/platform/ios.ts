// iOS 的部件样式（Apple HIG）与软键盘适配。启动时按平台载入，其他平台不下载。
import { adoptCss } from '../pages/login/css.ts';
import css from './ios.css' with { type: 'text' };
import { startKeyboardInset } from '../app/keyboard.ts';

export function start() {
  adoptCss('platform', css as string);
  startKeyboardInset(window, document.documentElement);
}
