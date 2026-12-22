// Linux 的部件样式（GNOME / libadwaita）。启动时按平台载入，其他平台不下载。
import { adoptCss } from '../pages/login/css.ts';
import css from './linux.css' with { type: 'text' };

export const start = () => adoptCss('platform', css as string);
