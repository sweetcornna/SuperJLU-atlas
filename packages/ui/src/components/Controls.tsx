import { useId, useRef } from 'preact/hooks';
import type { IconName } from '../tokens.ts';
import { Icon } from './Icon.tsx';

export interface SegOption<T extends string> { value: T; label: string; icon?: IconName }
/** 分段控件（radiogroup）：方向键切换；滑块随选中项平移。 */
export function Segmented<T extends string>({ options, value, onChange, label, size = 'md' }: { options: SegOption<T>[]; value: T; onChange(v: T): void; label: string; size?: 'sm' | 'md' }) {
  const idx = Math.max(0, options.findIndex(o => o.value === value));
  const ref = useRef<HTMLDivElement>(null);
  const onKey = (e: KeyboardEvent) => {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const n = (idx + d + options.length) % options.length;
    onChange(options[n]!.value);
    (ref.current?.children[n + 1] as HTMLElement | undefined)?.focus();
  };
  return (
    <div ref={ref} class={'seg seg-' + size} role="radiogroup" aria-label={label} onKeyDown={onKey} style={{ '--n': options.length, '--i': idx }}>
      <span class="seg-thumb" aria-hidden="true" />
      {options.map(o => (
        <button type="button" role="radio" aria-checked={o.value === value ? 'true' : 'false'} tabIndex={o.value === value ? 0 : -1} class="seg-opt" onClick={() => onChange(o.value)}>
          {o.icon && <Icon name={o.icon} size="sm" />}<span>{o.label}</span>
        </button>
      ))}
    </div>
  );
}

/** 开关（role=switch）。 */
export function Switch({ checked, onChange, label, disabled, id }: { checked: boolean; onChange(v: boolean): void; label: string; disabled?: boolean; id?: string }) {
  return (
    <button type="button" id={id} role="switch" aria-checked={checked ? 'true' : 'false'} aria-label={label} disabled={disabled} class="switch" onClick={() => onChange(!checked)}>
      <span class="switch-thumb" />
    </button>
  );
}

export interface TextFieldProps {
  label: string; value: string; onInput(v: string): void; hint?: string; error?: string | null; hideLabel?: boolean; id?: string; class?: string;
  type?: 'text' | 'date' | 'number' | 'password' | 'email' | 'tel' | 'url'; required?: boolean; name?: string; autoFocus?: boolean; maxLength?: number; placeholder?: string;
  autoComplete?: string; autoCapitalize?: 'none' | 'sentences'; autoCorrect?: 'on' | 'off'; spellcheck?: boolean; inputMode?: 'text' | 'numeric' | 'decimal' | 'tel' | 'email' | 'url'; min?: string | number; max?: string | number; disabled?: boolean;
}
/** 输入框：标签在上、说明/错误在下；错误时 aria-invalid 并关联说明。 */
export function TextField({ label, value, onInput, hint, error, id, hideLabel, class: cls, type = 'text', required, name, autoFocus, maxLength, placeholder, autoComplete, autoCapitalize, autoCorrect, spellcheck, inputMode, min, max, disabled }: TextFieldProps) {
  // UI4-P3-3：不再用 label 拼 id（label 带空格时 aria-describedby 的 IDREF 列表会被拆开，读屏关联不上错误说明）
  const auto = useId();
  const fid = id ?? 'f' + auto.replace(/[^a-zA-Z0-9_-]/g, '');
  const desc = error ? fid + '-err' : hint ? fid + '-hint' : undefined;
  return (
    <label class={'field' + (error ? ' field-error' : '') + (cls ? ' ' + cls : '')} for={fid}>
      <span class={hideLabel ? 'vh' : 'field-label t-footnote'}>{label}</span>
      <input id={fid} class="field-input" type={type as 'text' /* preact 11 的 input 类型按 type 分支，联合值需收窄 */} value={value} required={required} name={name} autoFocus={autoFocus} maxLength={maxLength} placeholder={placeholder}
        autoComplete={autoComplete} autoCapitalize={autoCapitalize} autoCorrect={autoCorrect} spellcheck={spellcheck} inputMode={inputMode} min={min} max={max} disabled={disabled} aria-invalid={error ? 'true' : undefined} aria-describedby={desc}
        onInput={e => onInput((e.currentTarget as HTMLInputElement).value)} />
      {error ? <span id={fid + '-err'} class="field-msg t-footnote" role="alert">{error}</span> : hint ? <span id={fid + '-hint'} class="field-msg t-footnote">{hint}</span> : null}
    </label>
  );
}

/** 搜索框：带放大镜与清除按钮；Esc 清空。 */
export function SearchField({ value, onInput, placeholder = '搜索', label = '搜索', autoFocus }: { value: string; onInput(v: string): void; placeholder?: string; label?: string; autoFocus?: boolean }) {
  return (
    <div class="search" role="search">
      <Icon name="search" size="sm" class="search-icon" />
      <input type="search" class="search-input" value={value} placeholder={placeholder} aria-label={label} autoFocus={autoFocus} enterKeyHint="search"
        onInput={e => onInput((e.currentTarget as HTMLInputElement).value)}
        onKeyDown={e => { if (e.key === 'Escape' && value) { e.stopPropagation(); onInput(''); } }} />
      {value && <button type="button" class="search-clear" aria-label="清除" onClick={() => onInput('')}><Icon name="close" size="sm" /></button>}
    </div>
  );
}
