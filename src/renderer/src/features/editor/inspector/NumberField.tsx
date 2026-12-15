import { useEffect, useRef, useState } from 'react';
import { InputNumber } from 'antd';
import type { Vec3 } from '@shared/types';

export interface EnterKeyEventLike {
  target?: unknown;
  currentTarget?: unknown;
}

export function readEnterRawValue(event: EnterKeyEventLike, fallback?: string): string | undefined {
  const target = event.target;
  if (typeof HTMLInputElement !== 'undefined' && target instanceof HTMLInputElement) {
    return target.value;
  }
  if (
    target &&
    typeof target === 'object' &&
    'value' in target &&
    typeof (target as { value?: unknown }).value === 'string'
  ) {
    return (target as { value: string }).value;
  }
  const currentTarget = event.currentTarget;
  if (
    currentTarget &&
    typeof currentTarget === 'object' &&
    'value' in currentTarget &&
    typeof (currentTarget as { value?: unknown }).value === 'string'
  ) {
    return (currentTarget as { value: string }).value;
  }
  return fallback;
}

export function readEnterNumberValue(event: EnterKeyEventLike, fallback: number | null): number | null {
  const raw = readEnterRawValue(event);
  if (raw === undefined) return fallback;
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

export function blurEnterTarget(event: EnterKeyEventLike): void {
  const target = event.target as { blur?: () => void } | null | undefined;
  if (target && typeof target.blur === 'function') {
    target.blur();
    return;
  }
  const currentTarget = event.currentTarget as { blur?: () => void } | null | undefined;
  if (currentTarget && typeof currentTarget.blur === 'function') {
    currentTarget.blur();
  }
}

export function useEnterBlurGuard() {
  const skipNextBlurFieldRef = useRef<string | null>(null);

  function mark(fieldKey: string): void {
    skipNextBlurFieldRef.current = fieldKey;
    queueMicrotask(() => {
      if (skipNextBlurFieldRef.current === fieldKey) {
        skipNextBlurFieldRef.current = null;
      }
    });
  }

  function consume(fieldKey: string): boolean {
    if (skipNextBlurFieldRef.current === fieldKey) {
      skipNextBlurFieldRef.current = null;
      return true;
    }
    return false;
  }

  function clear(fieldKey: string): void {
    if (skipNextBlurFieldRef.current === fieldKey) {
      skipNextBlurFieldRef.current = null;
    }
  }

  return { mark, consume, clear };
}

export interface NumberFieldProps {
  label: string;
  value: number;
  disabled?: boolean;
  min?: number;
  max?: number;
  step?: number;
  precision?: number;
  resetOnCommit?: boolean;
  onCommit(value: number): void;
}

export function NumberField({
  label,
  value,
  disabled,
  min,
  max,
  step,
  precision,
  resetOnCommit,
  onCommit
}: NumberFieldProps) {
  const [current, setCurrent] = useState<number | null>(value);
  const enterBlur = useEnterBlurGuard();
  useEffect(() => {
    setCurrent(value);
  }, [value]);

  function commit(nextValue: number | null = current) {
    if (nextValue === null || !Number.isFinite(nextValue)) {
      setCurrent(value);
      return;
    }
    if (min !== undefined && nextValue < min) {
      setCurrent(value);
      return;
    }
    if (max !== undefined && nextValue > max) {
      setCurrent(value);
      return;
    }
    if (nextValue !== value) {
      onCommit(nextValue);
      if (resetOnCommit) setCurrent(value);
    }
  }

  return (
    <label className="number-field">
      <span>{label}</span>
      <InputNumber
        classNames={{ root: 'number-field-root', input: 'number-field-input' }}
        aria-label={label}
        value={current}
        min={min}
        max={max}
        step={step}
        precision={precision}
        disabled={disabled}
        controls={false}
        onFocus={() => enterBlur.clear('value')}
        onChange={(next) => {
          enterBlur.clear('value');
          setCurrent(next);
        }}
        onBlur={() => {
          if (enterBlur.consume('value')) return;
          commit();
        }}
        onPressEnter={(event) => {
          enterBlur.mark('value');
          commit(readEnterNumberValue(event, current));
          blurEnterTarget(event);
        }}
      />
    </label>
  );
}

export interface AxisRowProps {
  label: string;
  value: Vec3;
  disabled?: boolean;
  resetOnCommit?: boolean;
  onChange(axis: number, value: number): void;
}

export function AxisRow({ label, value, disabled, resetOnCommit, onChange }: AxisRowProps) {
  return (
    <div className="inspector-row">
      <div className="inspector-label">{label}</div>
      <div className="axis-row">
        {(['X', 'Y', 'Z'] as const).map((axis, index) => (
          <NumberField
            key={axis}
            label={axis}
            value={Number(value[index].toFixed(3))}
            disabled={disabled}
            resetOnCommit={resetOnCommit}
            onCommit={(next) => onChange(index, next)}
          />
        ))}
      </div>
    </div>
  );
}
