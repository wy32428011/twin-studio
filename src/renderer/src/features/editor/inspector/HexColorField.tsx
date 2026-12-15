import { useEffect, useRef, useState } from 'react';
import { App as AntApplication, ColorPicker, Input } from 'antd';
import { blurEnterTarget, readEnterRawValue } from './NumberField';

export interface HexColorFieldProps {
  label: string;
  value: string;
  placeholder?: string;
  disabled?: boolean;
  onCommit(hex: string): void;
}

const HEX_COLOR_PATTERN = /^#[0-9a-f]{6}$/i;

export function HexColorField({ label, value, placeholder, disabled, onCommit }: HexColorFieldProps) {
  const { message } = AntApplication.useApp();
  const [draft, setDraft] = useState(value);
  const skipNextBlurRef = useRef(false);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  function commitHex(raw: string) {
    const trimmed = raw.trim();
    if (!HEX_COLOR_PATTERN.test(trimmed)) {
      setDraft(value);
      void message.warning('请输入 #RRGGBB 格式的颜色');
      return;
    }
    const normalized = trimmed.toLowerCase();
    setDraft(normalized);
    if (normalized !== value.toLowerCase()) {
      onCommit(normalized);
    }
  }

  return (
    <div className="hex-color-field">
      <ColorPicker
        size="small"
        format="hex"
        disabledAlpha
        disabledFormat
        value={HEX_COLOR_PATTERN.test(draft.trim()) ? draft.trim() : value}
        disabled={disabled}
        onChange={(color) => {
          const hex = color.toHexString().slice(0, 7).toLowerCase();
          if (HEX_COLOR_PATTERN.test(hex)) {
            setDraft(hex);
          }
        }}
        onChangeComplete={(color) => {
          const hex = color.toHexString().slice(0, 7).toLowerCase();
          commitHex(hex);
        }}
      />
      <Input
        className="hex-color-input"
        size="small"
        aria-label={label}
        placeholder={placeholder ?? '#ffffff'}
        value={draft}
        maxLength={7}
        disabled={disabled}
        onFocus={() => {
          skipNextBlurRef.current = false;
        }}
        onChange={(event) => {
          skipNextBlurRef.current = false;
          setDraft(event.target.value);
        }}
        onBlur={() => {
          if (skipNextBlurRef.current) {
            skipNextBlurRef.current = false;
            return;
          }
          commitHex(draft);
        }}
        onPressEnter={(event) => {
          skipNextBlurRef.current = true;
          commitHex(readEnterRawValue(event, draft) ?? draft);
          blurEnterTarget(event);
          queueMicrotask(() => {
            skipNextBlurRef.current = false;
          });
        }}
      />
    </div>
  );
}
