import type { TrendPoint } from './components';

/** 仅用于组件目录演示，不能作为真实设备数据。 */
export const SAMPLE_TREND: readonly TrendPoint[] = [
  { label: '09:00', value: 36 }, { label: '10:00', value: 48 }, { label: '11:00', value: 43 },
  { label: '12:00', value: 61 }, { label: '13:00', value: 58 }, { label: '14:00', value: 72 },
];
export const SAMPLE_RANKING = [
  { id: 'a', label: '研发中心', value: 428 }, { id: 'b', label: '智慧工厂', value: 356 },
  { id: 'c', label: '物流中心', value: 284 }, { id: 'd', label: '办公园区', value: 218 },
] as const;
export const SAMPLE_DEVICES = [
  { id: 'pump-1', name: '水泵 A', status: '运行', temperature: 36.2 },
  { id: 'pump-2', name: '水泵 B', status: '待机', temperature: 28.4 },
  { id: 'fan-1', name: '风机 C', status: '离线', temperature: null },
] as const;
export const SAMPLE_ALARMS = [
  { id: 'alarm-1', title: '水泵温度偏高', time: '2026-11-05 10:24', status: 'warning', source: '水泵 A', description: '演示告警，请勿视作实际设备状态。' },
  { id: 'alarm-2', title: '风机通信中断', time: '2026-11-05 09:10', status: 'error', source: '风机 C', description: '演示告警，请勿视作实际设备状态。' },
] as const;
