import { Alert, App as AntApplication, Button, InputNumber, Switch } from 'antd';
import { Vector3 } from 'three';
import { PatrolRouteParametersSchema } from '@shared/schema';
import type { PatrolRouteParameters, SceneEntity, Vec3 } from '@shared/types';
import { getRuntime } from '../runtimeRef';
import { updateEntity } from '../sceneOps';
import { AxisRow } from './NumberField';

export interface PatrolRouteFieldsProps {
  entity: SceneEntity;
  disabled: boolean;
}

export function PatrolRouteFields({ entity, disabled }: PatrolRouteFieldsProps) {
  const { message } = AntApplication.useApp();
  const result = PatrolRouteParametersSchema.safeParse(entity.parameters);
  if (!result.success) {
    return (
      <Alert
        type="error"
        showIcon
        title="巡检路线参数无效"
        description={result.error.issues[0]?.message}
      />
    );
  }
  const route = result.data;

  async function change(update: (draft: PatrolRouteParameters) => void) {
    try {
      await updateEntity(entity.entityId, (next) => {
        const draft = PatrolRouteParametersSchema.parse(next.parameters);
        update(draft);
        next.parameters = {
          waypoints: draft.waypoints.map((point) => ({ ...point })),
          loop: draft.loop
        };
      });
    } catch (error) {
      void message.error(error instanceof Error ? error.message : '无法更新巡检路线');
    }
  }

  async function addCurrentView() {
    const runtime = getRuntime();
    const object = runtime?.getObject3D(entity.entityId);
    if (!runtime || !object) {
      void message.error('三维场景尚未就绪');
      return;
    }
    object.updateWorldMatrix(true, false);
    const determinant = object.matrixWorld.determinant();
    if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-12) {
      void message.error('路线对象的缩放无效，无法记录当前视角');
      return;
    }
    const inverse = object.matrixWorld.clone().invert();
    const camera = runtime.captureCamera();
    const position = new Vector3(...camera.position).applyMatrix4(inverse);
    const target = new Vector3(...camera.target).applyMatrix4(inverse);
    if (![...position.toArray(), ...target.toArray()].every(Number.isFinite)) {
      void message.error('当前视角无法转换为路线坐标');
      return;
    }
    await change((draft) => {
      draft.waypoints.push({
        waypointId: crypto.randomUUID(),
        position: position.toArray() as Vec3,
        target: target.toArray() as Vec3,
        durationSeconds: 3
      });
    });
  }

  return (
    <div className="patrol-fields">
      <p className="dialog-hint">记录当前相机位置与目标；路线随对象变换，运行时只移动视角，不控制设备。</p>
      <div className="property-row">
        <span>循环巡检</span>
        <Switch
          aria-label="循环巡检"
          checked={route.loop}
          disabled={disabled}
          onChange={(value) =>
            void change((draft) => {
              draft.loop = value;
            })
          }
        />
      </div>
      <Button block disabled={disabled || route.waypoints.length >= 256} onClick={() => void addCurrentView()}>
        添加当前视角
      </Button>
      {route.waypoints.length === 0 && <p className="dialog-hint">至少添加两个视点才能在预览中巡检。</p>}
      {route.waypoints.map((point, index) => (
        <div className="patrol-waypoint" key={point.waypointId}>
          <div className="patrol-waypoint-heading">
            <strong>视点 {index + 1}</strong>
            <div>
              <Button
                size="small"
                disabled={disabled || index === 0}
                onClick={() =>
                  void change((draft) => {
                    const at = draft.waypoints.findIndex((item) => item.waypointId === point.waypointId);
                    if (at > 0) {
                      [draft.waypoints[at - 1], draft.waypoints[at]] = [draft.waypoints[at], draft.waypoints[at - 1]];
                    }
                  })
                }
              >
                上移
              </Button>
              <Button
                size="small"
                disabled={disabled || index === route.waypoints.length - 1}
                onClick={() =>
                  void change((draft) => {
                    const at = draft.waypoints.findIndex((item) => item.waypointId === point.waypointId);
                    if (at >= 0 && at < draft.waypoints.length - 1) {
                      [draft.waypoints[at], draft.waypoints[at + 1]] = [draft.waypoints[at + 1], draft.waypoints[at]];
                    }
                  })
                }
              >
                下移
              </Button>
              <Button
                size="small"
                danger
                disabled={disabled}
                onClick={() =>
                  void change((draft) => {
                    draft.waypoints = draft.waypoints.filter((item) => item.waypointId !== point.waypointId);
                  })
                }
              >
                删除
              </Button>
            </div>
          </div>
          <AxisRow
            label="视点位置（本地米）"
            value={point.position}
            disabled={disabled}
            onChange={(axis, value) =>
              void change((draft) => {
                const item = draft.waypoints.find((entry) => entry.waypointId === point.waypointId);
                if (item) item.position[axis] = value;
              })
            }
          />
          <AxisRow
            label="观察目标（本地米）"
            value={point.target}
            disabled={disabled}
            onChange={(axis, value) =>
              void change((draft) => {
                const item = draft.waypoints.find((entry) => entry.waypointId === point.waypointId);
                if (item) item.target[axis] = value;
              })
            }
          />
          <div className="property-row">
            <span>至下一视点（秒）</span>
            <InputNumber
              aria-label={`视点 ${index + 1} 过渡秒数`}
              min={0.1}
              max={3600}
              step={0.5}
              value={point.durationSeconds}
              disabled={disabled}
              onChange={(value) => {
                if (value !== null && Number.isFinite(value)) {
                  void change((draft) => {
                    const item = draft.waypoints.find((entry) => entry.waypointId === point.waypointId);
                    if (item) item.durationSeconds = value;
                  });
                }
              }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}
