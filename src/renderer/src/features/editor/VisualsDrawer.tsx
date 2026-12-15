import { useEffect, useRef, useState } from 'react';
import { Alert, App as AntApplication, Button, Collapse, InputNumber, Select, Slider, Switch, Tabs } from 'antd';
import { CloseOutlined, EnvironmentOutlined } from '@ant-design/icons';
import { Euler, MathUtils, Quaternion } from 'three';
import {
  LIGHTING_VISUAL_PRESETS,
  identityTransform,
  resolveEnvironmentFogSettings,
  resolveLightingVisualSettings
} from '@shared/schema';
import type {
  EnvironmentLighting,
  GroundStyle,
  LightingPreset,
  SceneEnvironmentSettings,
  SceneLightingSettings,
  ShadowQuality,
  SkyBackground,
  ToneMappingMode,
  Vec3
} from '@shared/types';
import { useAppStore } from '../../store/app';
import { HexColorField } from './inspector/HexColorField';
import { AxisRow, blurEnterTarget, readEnterNumberValue, useEnterBlurGuard } from './inspector/NumberField';
import { RegionViews } from './RegionViews';
import { getRuntime } from './runtimeRef';
import { updateVisualSettings } from './sceneOps';
import './editor-panels.css';

export interface VisualsDrawerProps {
  open: boolean;
  onClose(): void;
  onOpenBake(): void;
}

function isCubeAsset(value: unknown): boolean {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export function VisualsDrawer({ open, onClose, onOpenBake }: VisualsDrawerProps) {
  const { message } = AntApplication.useApp();
  const scene = useAppStore((state) => state.scene);
  const assets = useAppStore((state) => state.assets);
  const session = useAppStore((state) => state.session);
  const runtimeLoading = useAppStore((state) => state.runtimeLoading);
  const operationPending = useAppStore((state) => state.operationPending);
  const transformDragging = useAppStore((state) => state.transformDragging);
  const saving = useAppStore((state) => state.saving);
  const contextState = useAppStore((state) => state.contextState);
  const runtimeError = useAppStore((state) => state.runtimeError);

  const readOnly = (session?.readOnly ?? true) || contextState !== 'ready';
  const busy = runtimeLoading || operationPending || transformDragging || saving || Boolean(runtimeError);
  const disabled = readOnly || busy;

  const [activeTab, setActiveTab] = useState<'lighting' | 'regions'>('lighting');
  const [selectedRegionId, setSelectedRegionId] = useState<string | null>(null);

  // Local slider/numeric drafts for smooth dragging & validation before commit
  const [ambientDraft, setAmbientDraft] = useState<number | null>(0.8);
  const [exposureDraft, setExposureDraft] = useState<number | null>(1);
  const [bloomStrengthDraft, setBloomStrengthDraft] = useState<number | null>(0.35);
  const [bloomRadiusDraft, setBloomRadiusDraft] = useState<number | null>(0.4);
  const [bloomThresholdDraft, setBloomThresholdDraft] = useState<number | null>(0.9);
  const [fogNearDraft, setFogNearDraft] = useState<number | null>(20);
  const [fogFarDraft, setFogFarDraft] = useState<number | null>(180);
  const [fogDensityDraft, setFogDensityDraft] = useState<number | null>(0.004);
  const [opacityDraft, setOpacityDraft] = useState<number>(1);
  const [blurDraft, setBlurDraft] = useState<number>(0);

  // Pending incomplete asset selections (when user picks equirectangular/cubemap or asset illumination before choosing an assetId)
  const [pendingBackground, setPendingBackground] = useState<Extract<
    SkyBackground,
    { kind: 'equirectangular' | 'cubemap' }
  > | null>(null);
  const [pendingIllumination, setPendingIllumination] = useState<Extract<
    EnvironmentLighting,
    { kind: 'asset' }
  > | null>(null);

  const [variants, setVariants] = useState<string[]>([]);
  const [variantsLoading, setVariantsLoading] = useState(false);
  const [variantsError, setVariantsError] = useState<string | null>(null);

  const dragPreviewSceneIdRef = useRef<string | null>(null);
  const dragLightingActiveRef = useRef(false);
  const enterBlur = useEnterBlurGuard();

  const resolvedLighting = scene ? resolveLightingVisualSettings(scene.lighting) : null;
  const resolvedFog = scene ? resolveEnvironmentFogSettings(scene.environment) : null;

  useEffect(() => {
    if (!scene) return;
    const visual = resolveLightingVisualSettings(scene.lighting);
    const fog = resolveEnvironmentFogSettings(scene.environment);
    setAmbientDraft(scene.lighting.ambientIntensity);
    setExposureDraft(scene.lighting.exposure);
    setBloomStrengthDraft(visual.bloom.strength);
    setBloomRadiusDraft(visual.bloom.radius);
    setBloomThresholdDraft(visual.bloom.threshold);
    setFogNearDraft(fog.near);
    setFogFarDraft(fog.far);
    setFogDensityDraft(fog.density);
    setOpacityDraft(scene.environment.modelOpacity);
    setBlurDraft(
      scene.environment.background.kind === 'equirectangular' || scene.environment.background.kind === 'cubemap'
        ? scene.environment.background.blurriness
        : 0
    );
    setPendingBackground(null);
    setPendingIllumination(null);
  }, [scene?.sceneId, scene?.lighting, scene?.environment]);

  useEffect(() => {
    if (!open && dragLightingActiveRef.current) {
      const currentScene = useAppStore.getState().scene;
      if (currentScene && dragPreviewSceneIdRef.current === currentScene.sceneId) {
        try {
          getRuntime()?.setLighting(currentScene.lighting);
        } catch {
          /* ignore if runtime unavailable */
        }
      }
      dragLightingActiveRef.current = false;
      dragPreviewSceneIdRef.current = null;
    }
  }, [open]);

  useEffect(() => {
    return () => {
      if (dragLightingActiveRef.current) {
        const currentScene = useAppStore.getState().scene;
        if (currentScene && dragPreviewSceneIdRef.current === currentScene.sceneId) {
          try {
            getRuntime()?.setLighting(currentScene.lighting);
          } catch {
            /* ignore */
          }
        }
        dragLightingActiveRef.current = false;
      }
    };
  }, []);

  const envModelAssetId = scene?.environment.modelAssetId ?? null;
  useEffect(() => {
    if (!open || !envModelAssetId) {
      setVariants([]);
      setVariantsLoading(false);
      setVariantsError(null);
      return;
    }
    const asset = assets.find((item) => item.assetId === envModelAssetId);
    const runtime = getRuntime();
    if (!asset || !runtime) {
      setVariants([]);
      setVariantsLoading(false);
      setVariantsError(asset ? '三维场景尚未就绪。' : '所选环境资源不存在。');
      return;
    }
    let active = true;
    setVariants([]);
    setVariantsError(null);
    setVariantsLoading(true);
    void runtime
      .getModelVariants(asset)
      .then((names) => {
        if (active) setVariants(names);
      })
      .catch((error: unknown) => {
        if (active) setVariantsError(error instanceof Error ? error.message : '无法读取环境模型变体。');
      })
      .finally(() => {
        if (active) setVariantsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, scene?.sceneId, envModelAssetId, assets]);

  if (!open || !scene || !resolvedLighting || !resolvedFog) return null;

  const lighting = scene.lighting;
  const environment = scene.environment;
  const displayBackground: SkyBackground = pendingBackground ?? environment.background;
  const displayIllumination: EnvironmentLighting = pendingIllumination ?? environment.illumination;
  const skyAssets = assets.filter((asset) => asset.kind === 'skybox');
  const environmentAsset = assets.find((asset) => asset.assetId === environment.modelAssetId);
  const rotation = new Euler().setFromQuaternion(
    new Quaternion(...environment.modelTransform.rotationQuaternion).normalize(),
    'XYZ'
  );
  const rotationDegrees = [rotation.x, rotation.y, rotation.z].map((value) => MathUtils.radToDeg(value)) as Vec3;

  function previewLighting(mutate: (draft: SceneLightingSettings) => void) {
    if (disabled || !scene) return;
    const runtime = getRuntime();
    if (!runtime) return;
    const next = structuredClone(scene.lighting);
    mutate(next);
    dragLightingActiveRef.current = true;
    dragPreviewSceneIdRef.current = scene.sceneId;
    try {
      runtime.setLighting(next);
    } catch {
      /* ignore transient preview error */
    }
  }

  async function commitLighting(mutate: (draft: SceneLightingSettings) => void) {
    dragLightingActiveRef.current = false;
    dragPreviewSceneIdRef.current = null;
    try {
      await updateVisualSettings(
        (draft) => {
          mutate(draft.lighting);
        },
        { environment: false, lighting: true }
      );
    } catch (error) {
      void message.error(error instanceof Error ? error.message : '无法更新光照设置');
    }
  }

  async function commitEnvironment(mutate: (draft: SceneEnvironmentSettings) => void) {
    try {
      await updateVisualSettings(
        (draft) => {
          mutate(draft.environment);
        },
        { environment: true, lighting: false }
      );
    } catch (error) {
      void message.error(error instanceof Error ? error.message : '无法更新环境设置');
    }
  }

  function applyPreset(preset: LightingPreset) {
    if (preset === 'custom') {
      void commitLighting((draft) => {
        draft.preset = 'custom';
      });
      return;
    }
    const cfg = LIGHTING_VISUAL_PRESETS[preset];
    void commitLighting((draft) => {
      draft.preset = preset;
      draft.ambientIntensity = cfg.ambientIntensity;
      draft.sceneLightsEnabled = cfg.sceneLightsEnabled;
      draft.exposure = cfg.exposure;
      draft.shadows = cfg.shadows;
      draft.toneMapping = cfg.toneMapping;
      draft.shadowQuality = cfg.shadowQuality;
      draft.defaultIbl = cfg.defaultIbl;
      draft.groundStyle = cfg.groundStyle;
      draft.bloom = { ...cfg.bloom };
    });
  }

  function commitBoundedLightingNumber(
    raw: number | null,
    min: number,
    max: number,
    fallback: number,
    label: string,
    setDraft: (v: number) => void,
    applyValue: (draft: SceneLightingSettings, val: number) => void
  ) {
    if (raw === null || !Number.isFinite(raw) || raw < min || raw > max) {
      setDraft(fallback);
      if (dragLightingActiveRef.current && scene) {
        dragLightingActiveRef.current = false;
        try {
          getRuntime()?.setLighting(scene.lighting);
        } catch {
          /* ignore */
        }
      }
      void message.warning(`${label}必须为 ${min} ~ ${max}`);
      return;
    }
    setDraft(raw);
    void commitLighting((draft) => applyValue(draft, raw));
  }

  function commitFogNear(raw: number | null) {
    if (raw === null || !Number.isFinite(raw) || raw < 0 || raw > 100_000) {
      setFogNearDraft(resolvedFog!.near);
      void message.warning('雾近距必须为 0 ~ 100000');
      return;
    }
    if (resolvedFog!.kind === 'linear' && raw >= resolvedFog!.far) {
      setFogNearDraft(resolvedFog!.near);
      void message.warning('线性雾近距必须小于远距');
      return;
    }
    setFogNearDraft(raw);
    if (raw !== resolvedFog!.near) {
      void commitEnvironment((draft) => {
        draft.fog = { ...resolveEnvironmentFogSettings(draft), near: raw };
      });
    }
  }

  function commitFogFar(raw: number | null) {
    if (raw === null || !Number.isFinite(raw) || raw <= 0 || raw > 1_000_000) {
      setFogFarDraft(resolvedFog!.far);
      void message.warning('雾远距必须大于 0 且不超过 1000000');
      return;
    }
    if (resolvedFog!.kind === 'linear' && raw <= resolvedFog!.near) {
      setFogFarDraft(resolvedFog!.far);
      void message.warning('线性雾远距必须大于近距');
      return;
    }
    setFogFarDraft(raw);
    if (raw !== resolvedFog!.far) {
      void commitEnvironment((draft) => {
        draft.fog = { ...resolveEnvironmentFogSettings(draft), far: raw };
      });
    }
  }

  function commitFogDensity(raw: number | null) {
    if (raw === null || !Number.isFinite(raw) || raw < 0 || raw > 1) {
      setFogDensityDraft(resolvedFog!.density);
      void message.warning('雾浓度必须为 0 ~ 1');
      return;
    }
    setFogDensityDraft(raw);
    if (raw !== resolvedFog!.density) {
      void commitEnvironment((draft) => {
        draft.fog = { ...resolveEnvironmentFogSettings(draft), density: raw };
      });
    }
  }

  function chooseBackgroundKind(kind: SkyBackground['kind']) {
    if (kind === 'equirectangular' || kind === 'cubemap') {
      setPendingBackground({
        kind,
        visible: true,
        assetId: '',
        intensity: 1,
        rotationYDegrees: 0,
        blurriness: 0
      });
      return;
    }
    setPendingBackground(null);
    void commitEnvironment((draft) => {
      if (kind === 'none') {
        draft.background = { kind: 'none' };
      } else if (kind === 'color') {
        draft.background = { kind: 'color', visible: true, color: '#263b4b' };
      } else {
        draft.background = {
          kind: 'procedural',
          visible: true,
          turbidity: 2,
          rayleigh: 1,
          mieCoefficient: 0.005,
          mieDirectionalG: 0.8,
          sunElevationDegrees: 35,
          sunAzimuthDegrees: 180
        };
      }
      if ((kind === 'none' || kind === 'color') && draft.illumination.kind === 'background') {
        draft.illumination = { kind: 'off' };
      }
    });
  }

  function changeEnvModelAxis(kind: 'position' | 'rotation', axis: number, value: number) {
    void commitEnvironment((draft) => {
      if (kind === 'position') {
        draft.modelTransform.position[axis] = value;
        return;
      }
      const current = new Euler().setFromQuaternion(
        new Quaternion(...draft.modelTransform.rotationQuaternion).normalize(),
        'XYZ'
      );
      if (axis === 0) current.x = MathUtils.degToRad(value);
      else if (axis === 1) current.y = MathUtils.degToRad(value);
      else current.z = MathUtils.degToRad(value);
      const next = new Quaternion().setFromEuler(current);
      draft.modelTransform.rotationQuaternion = [next.x, next.y, next.z, next.w];
    });
  }

  const presetOptions: Array<{ value: LightingPreset; label: string }> = [
    ...(Object.entries(LIGHTING_VISUAL_PRESETS) as Array<[Exclude<LightingPreset, 'custom'>, { label: string }]>).map(
      ([value, config]) => ({ value, label: config.label })
    ),
    { value: 'custom', label: '自定义' }
  ];

  const collapseItems = [
    {
      key: 'preset',
      label: '视觉预设与光照',
      children: (
        <div className="visuals-section-body">
          <div className="property-row">
            <span>视觉预设</span>
            <Select<LightingPreset>
              size="small"
              aria-label="视觉预设"
              value={lighting.preset}
              disabled={disabled}
              options={presetOptions}
              onChange={applyPreset}
            />
          </div>
          <div className="property-row">
            <span>色调映射</span>
            <Select<ToneMappingMode>
              size="small"
              aria-label="色调映射"
              value={resolvedLighting.toneMapping}
              disabled={disabled}
              options={[
                { value: 'aces', label: 'ACES Filmic' },
                { value: 'agx', label: 'AgX' },
                { value: 'neutral', label: 'Neutral' }
              ]}
              onSelect={(toneMapping) => {
                if (lighting.toneMapping !== toneMapping) {
                  void commitLighting((draft) => {
                    draft.toneMapping = toneMapping;
                  });
                }
              }}
            />
          </div>
          <div className="property-row">
            <span>阴影质量</span>
            <Select<ShadowQuality>
              size="small"
              aria-label="阴影质量"
              value={resolvedLighting.shadowQuality}
              disabled={disabled}
              options={[
                { value: 'low', label: '低 (512)' },
                { value: 'medium', label: '中 (1024)' },
                { value: 'high', label: '高 (2048)' }
              ]}
              onSelect={(shadowQuality) => {
                if (lighting.shadowQuality !== shadowQuality) {
                  void commitLighting((draft) => {
                    draft.shadowQuality = shadowQuality;
                  });
                }
              }}
            />
          </div>
          <div className="property-row">
            <span>地面样式</span>
            <Select<GroundStyle>
              size="small"
              aria-label="地面样式"
              value={resolvedLighting.groundStyle}
              disabled={disabled}
              options={[
                { value: 'none', label: '无地面' },
                { value: 'grid', label: '网格地面' },
                { value: 'matte-shadow', label: '阴影地面' },
                { value: 'concrete', label: '混凝土地面' }
              ]}
              onSelect={(groundStyle) => {
                if (lighting.groundStyle !== groundStyle) {
                  void commitLighting((draft) => {
                    draft.groundStyle = groundStyle;
                  });
                }
              }}
            />
          </div>
          <div className="property-row">
            <span>默认 IBL</span>
            <Switch
              size="small"
              aria-label="默认 IBL"
              checked={resolvedLighting.defaultIbl}
              disabled={disabled}
              onChange={(defaultIbl) =>
                void commitLighting((draft) => {
                  draft.defaultIbl = defaultIbl;
                })
              }
            />
          </div>
          <div className="property-row">
            <span>启用场景灯光</span>
            <Switch
              size="small"
              aria-label="启用场景灯光"
              checked={lighting.sceneLightsEnabled !== false}
              disabled={disabled}
              onChange={(sceneLightsEnabled) =>
                void commitLighting((draft) => {
                  draft.sceneLightsEnabled = sceneLightsEnabled;
                })
              }
            />
          </div>
          <div className="property-row">
            <span>启用实时阴影</span>
            <Switch
              size="small"
              aria-label="启用实时阴影"
              checked={lighting.shadows}
              disabled={disabled}
              onChange={(shadows) =>
                void commitLighting((draft) => {
                  draft.shadows = shadows;
                })
              }
            />
          </div>
          <div className="visuals-slider-block">
            <div className="property-row">
              <span>环境光强度</span>
              <InputNumber
                size="small"
                aria-label="环境光强度"
                min={0}
                max={10}
                step={0.05}
                value={ambientDraft}
                disabled={disabled}
                controls={false}
                onFocus={() => enterBlur.clear('ambient')}
                onChange={(next) => {
                  enterBlur.clear('ambient');
                  setAmbientDraft(next);
                }}
                onBlur={() => {
                  if (enterBlur.consume('ambient')) return;
                  commitBoundedLightingNumber(
                    ambientDraft,
                    0,
                    10,
                    lighting.ambientIntensity,
                    '环境光强度',
                    setAmbientDraft,
                    (draft, v) => {
                      draft.ambientIntensity = v;
                    }
                  );
                }}
                onPressEnter={(event) => {
                  enterBlur.mark('ambient');
                  commitBoundedLightingNumber(
                    readEnterNumberValue(event, ambientDraft),
                    0,
                    10,
                    lighting.ambientIntensity,
                    '环境光强度',
                    setAmbientDraft,
                    (draft, v) => {
                      draft.ambientIntensity = v;
                    }
                  );
                  blurEnterTarget(event);
                }}
              />
            </div>
            <Slider
              min={0}
              max={5}
              step={0.05}
              value={typeof ambientDraft === 'number' && Number.isFinite(ambientDraft) ? Math.min(5, Math.max(0, ambientDraft)) : lighting.ambientIntensity}
              disabled={disabled}
              onChange={(val) => {
                setAmbientDraft(val);
                previewLighting((draft) => {
                  draft.ambientIntensity = val;
                });
              }}
              onChangeComplete={(val) =>
                commitBoundedLightingNumber(
                  val,
                  0,
                  10,
                  lighting.ambientIntensity,
                  '环境光强度',
                  setAmbientDraft,
                  (draft, v) => {
                    draft.ambientIntensity = v;
                  }
                )
              }
            />
          </div>
          <div className="visuals-slider-block">
            <div className="property-row">
              <span>曝光</span>
              <InputNumber
                size="small"
                aria-label="曝光"
                min={0}
                max={8}
                step={0.05}
                value={exposureDraft}
                disabled={disabled}
                controls={false}
                onFocus={() => enterBlur.clear('exposure')}
                onChange={(next) => {
                  enterBlur.clear('exposure');
                  setExposureDraft(next);
                }}
                onBlur={() => {
                  if (enterBlur.consume('exposure')) return;
                  commitBoundedLightingNumber(
                    exposureDraft,
                    0,
                    8,
                    lighting.exposure,
                    '曝光',
                    setExposureDraft,
                    (draft, v) => {
                      draft.exposure = v;
                    }
                  );
                }}
                onPressEnter={(event) => {
                  enterBlur.mark('exposure');
                  commitBoundedLightingNumber(
                    readEnterNumberValue(event, exposureDraft),
                    0,
                    8,
                    lighting.exposure,
                    '曝光',
                    setExposureDraft,
                    (draft, v) => {
                      draft.exposure = v;
                    }
                  );
                  blurEnterTarget(event);
                }}
              />
            </div>
            <Slider
              min={0}
              max={4}
              step={0.05}
              value={typeof exposureDraft === 'number' && Number.isFinite(exposureDraft) ? Math.min(4, Math.max(0, exposureDraft)) : lighting.exposure}
              disabled={disabled}
              onChange={(val) => {
                setExposureDraft(val);
                previewLighting((draft) => {
                  draft.exposure = val;
                });
              }}
              onChangeComplete={(val) =>
                commitBoundedLightingNumber(
                  val,
                  0,
                  8,
                  lighting.exposure,
                  '曝光',
                  setExposureDraft,
                  (draft, v) => {
                    draft.exposure = v;
                  }
                )
              }
            />
          </div>
        </div>
      )
    },
    {
      key: 'atmosphere',
      label: '泛光与雾效',
      children: (
        <div className="visuals-section-body">
          <div className="property-row">
            <span>泛光 (Bloom)</span>
            <Switch
              size="small"
              aria-label="泛光"
              checked={resolvedLighting.bloom.enabled}
              disabled={disabled}
              onChange={(enabled) =>
                void commitLighting((draft) => {
                  draft.bloom = { ...resolveLightingVisualSettings(draft).bloom, enabled };
                })
              }
            />
          </div>
          {resolvedLighting.bloom.enabled && (
            <>
              <div className="visuals-slider-block">
                <div className="property-row">
                  <span>泛光强度</span>
                  <InputNumber
                    size="small"
                    aria-label="泛光强度"
                    min={0}
                    max={3}
                    step={0.05}
                    value={bloomStrengthDraft}
                    disabled={disabled}
                    controls={false}
                    onFocus={() => enterBlur.clear('bloomStrength')}
                    onChange={(next) => {
                      enterBlur.clear('bloomStrength');
                      setBloomStrengthDraft(next);
                    }}
                    onBlur={() => {
                      if (enterBlur.consume('bloomStrength')) return;
                      commitBoundedLightingNumber(
                        bloomStrengthDraft,
                        0,
                        3,
                        resolvedLighting.bloom.strength,
                        '泛光强度',
                        setBloomStrengthDraft,
                        (draft, v) => {
                          draft.bloom = { ...resolveLightingVisualSettings(draft).bloom, strength: v };
                        }
                      );
                    }}
                    onPressEnter={(event) => {
                      enterBlur.mark('bloomStrength');
                      commitBoundedLightingNumber(
                        readEnterNumberValue(event, bloomStrengthDraft),
                        0,
                        3,
                        resolvedLighting.bloom.strength,
                        '泛光强度',
                        setBloomStrengthDraft,
                        (draft, v) => {
                          draft.bloom = { ...resolveLightingVisualSettings(draft).bloom, strength: v };
                        }
                      );
                      blurEnterTarget(event);
                    }}
                  />
                </div>
                <Slider
                  min={0}
                  max={3}
                  step={0.05}
                  value={typeof bloomStrengthDraft === 'number' && Number.isFinite(bloomStrengthDraft) ? Math.min(3, Math.max(0, bloomStrengthDraft)) : resolvedLighting.bloom.strength}
                  disabled={disabled}
                  onChange={(val) => {
                    setBloomStrengthDraft(val);
                    previewLighting((draft) => {
                      draft.bloom = { ...resolveLightingVisualSettings(draft).bloom, strength: val };
                    });
                  }}
                  onChangeComplete={(val) =>
                    commitBoundedLightingNumber(
                      val,
                      0,
                      3,
                      resolvedLighting.bloom.strength,
                      '泛光强度',
                      setBloomStrengthDraft,
                      (draft, v) => {
                        draft.bloom = { ...resolveLightingVisualSettings(draft).bloom, strength: v };
                      }
                    )
                  }
                />
              </div>
              <div className="visuals-slider-block">
                <div className="property-row">
                  <span>泛光半径</span>
                  <InputNumber
                    size="small"
                    aria-label="泛光半径"
                    min={0}
                    max={2}
                    step={0.05}
                    value={bloomRadiusDraft}
                    disabled={disabled}
                    controls={false}
                    onFocus={() => enterBlur.clear('bloomRadius')}
                    onChange={(next) => {
                      enterBlur.clear('bloomRadius');
                      setBloomRadiusDraft(next);
                    }}
                    onBlur={() => {
                      if (enterBlur.consume('bloomRadius')) return;
                      commitBoundedLightingNumber(
                        bloomRadiusDraft,
                        0,
                        2,
                        resolvedLighting.bloom.radius,
                        '泛光半径',
                        setBloomRadiusDraft,
                        (draft, v) => {
                          draft.bloom = { ...resolveLightingVisualSettings(draft).bloom, radius: v };
                        }
                      );
                    }}
                    onPressEnter={(event) => {
                      enterBlur.mark('bloomRadius');
                      commitBoundedLightingNumber(
                        readEnterNumberValue(event, bloomRadiusDraft),
                        0,
                        2,
                        resolvedLighting.bloom.radius,
                        '泛光半径',
                        setBloomRadiusDraft,
                        (draft, v) => {
                          draft.bloom = { ...resolveLightingVisualSettings(draft).bloom, radius: v };
                        }
                      );
                      blurEnterTarget(event);
                    }}
                  />
                </div>
                <Slider
                  min={0}
                  max={2}
                  step={0.05}
                  value={typeof bloomRadiusDraft === 'number' && Number.isFinite(bloomRadiusDraft) ? Math.min(2, Math.max(0, bloomRadiusDraft)) : resolvedLighting.bloom.radius}
                  disabled={disabled}
                  onChange={(val) => {
                    setBloomRadiusDraft(val);
                    previewLighting((draft) => {
                      draft.bloom = { ...resolveLightingVisualSettings(draft).bloom, radius: val };
                    });
                  }}
                  onChangeComplete={(val) =>
                    commitBoundedLightingNumber(
                      val,
                      0,
                      2,
                      resolvedLighting.bloom.radius,
                      '泛光半径',
                      setBloomRadiusDraft,
                      (draft, v) => {
                        draft.bloom = { ...resolveLightingVisualSettings(draft).bloom, radius: v };
                      }
                    )
                  }
                />
              </div>
              <div className="visuals-slider-block">
                <div className="property-row">
                  <span>泛光阈值</span>
                  <InputNumber
                    size="small"
                    aria-label="泛光阈值"
                    min={0}
                    max={5}
                    step={0.05}
                    value={bloomThresholdDraft}
                    disabled={disabled}
                    controls={false}
                    onFocus={() => enterBlur.clear('bloomThreshold')}
                    onChange={(next) => {
                      enterBlur.clear('bloomThreshold');
                      setBloomThresholdDraft(next);
                    }}
                    onBlur={() => {
                      if (enterBlur.consume('bloomThreshold')) return;
                      commitBoundedLightingNumber(
                        bloomThresholdDraft,
                        0,
                        5,
                        resolvedLighting.bloom.threshold,
                        '泛光阈值',
                        setBloomThresholdDraft,
                        (draft, v) => {
                          draft.bloom = { ...resolveLightingVisualSettings(draft).bloom, threshold: v };
                        }
                      );
                    }}
                    onPressEnter={(event) => {
                      enterBlur.mark('bloomThreshold');
                      commitBoundedLightingNumber(
                        readEnterNumberValue(event, bloomThresholdDraft),
                        0,
                        5,
                        resolvedLighting.bloom.threshold,
                        '泛光阈值',
                        setBloomThresholdDraft,
                        (draft, v) => {
                          draft.bloom = { ...resolveLightingVisualSettings(draft).bloom, threshold: v };
                        }
                      );
                      blurEnterTarget(event);
                    }}
                  />
                </div>
                <Slider
                  min={0}
                  max={5}
                  step={0.05}
                  value={typeof bloomThresholdDraft === 'number' && Number.isFinite(bloomThresholdDraft) ? Math.min(5, Math.max(0, bloomThresholdDraft)) : resolvedLighting.bloom.threshold}
                  disabled={disabled}
                  onChange={(val) => {
                    setBloomThresholdDraft(val);
                    previewLighting((draft) => {
                      draft.bloom = { ...resolveLightingVisualSettings(draft).bloom, threshold: val };
                    });
                  }}
                  onChangeComplete={(val) =>
                    commitBoundedLightingNumber(
                      val,
                      0,
                      5,
                      resolvedLighting.bloom.threshold,
                      '泛光阈值',
                      setBloomThresholdDraft,
                      (draft, v) => {
                        draft.bloom = { ...resolveLightingVisualSettings(draft).bloom, threshold: v };
                      }
                    )
                  }
                />
              </div>
            </>
          )}

          <div className="property-row">
            <span>启用雾效</span>
            <Switch
              size="small"
              aria-label="启用雾效"
              checked={resolvedFog.enabled}
              disabled={disabled}
              onChange={(enabled) =>
                void commitEnvironment((draft) => {
                  draft.fog = { ...resolveEnvironmentFogSettings(draft), enabled };
                })
              }
            />
          </div>
          {resolvedFog.enabled && (
            <>
              <div className="property-row">
                <span>雾效类型</span>
                <Select<'linear' | 'exp2'>
                  size="small"
                  aria-label="雾效类型"
                  value={resolvedFog.kind}
                  disabled={disabled}
                  options={[
                    { value: 'linear', label: '线性雾' },
                    { value: 'exp2', label: '指数雾 (Exp2)' }
                  ]}
                  onSelect={(kind) => {
                    if (environment.fog?.kind !== kind) {
                      void commitEnvironment((draft) => {
                        const current = resolveEnvironmentFogSettings(draft);
                        const far = kind === 'linear' && current.far <= current.near ? current.near + 50 : current.far;
                        draft.fog = { ...current, kind, far };
                      });
                    }
                  }}
                />
              </div>
              <div className="property-row">
                <span>雾颜色</span>
                <HexColorField
                  label="雾颜色"
                  placeholder="#1e2c3a"
                  value={resolvedFog.color}
                  disabled={disabled}
                  onCommit={(color) =>
                    void commitEnvironment((draft) => {
                      draft.fog = { ...resolveEnvironmentFogSettings(draft), color };
                    })
                  }
                />
              </div>
              {resolvedFog.kind === 'linear' ? (
                <>
                  <div className="property-row">
                    <span>雾近距</span>
                    <InputNumber
                      size="small"
                      aria-label="雾近距"
                      min={0}
                      max={100_000}
                      value={fogNearDraft}
                      disabled={disabled}
                      controls={false}
                      onFocus={() => enterBlur.clear('fogNear')}
                      onChange={(next) => {
                        enterBlur.clear('fogNear');
                        setFogNearDraft(next);
                      }}
                      onBlur={() => {
                        if (enterBlur.consume('fogNear')) return;
                        commitFogNear(fogNearDraft);
                      }}
                      onPressEnter={(event) => {
                        enterBlur.mark('fogNear');
                        commitFogNear(readEnterNumberValue(event, fogNearDraft));
                        blurEnterTarget(event);
                      }}
                    />
                  </div>
                  <div className="property-row">
                    <span>雾远距</span>
                    <InputNumber
                      size="small"
                      aria-label="雾远距"
                      min={0.01}
                      max={1_000_000}
                      value={fogFarDraft}
                      disabled={disabled}
                      controls={false}
                      onFocus={() => enterBlur.clear('fogFar')}
                      onChange={(next) => {
                        enterBlur.clear('fogFar');
                        setFogFarDraft(next);
                      }}
                      onBlur={() => {
                        if (enterBlur.consume('fogFar')) return;
                        commitFogFar(fogFarDraft);
                      }}
                      onPressEnter={(event) => {
                        enterBlur.mark('fogFar');
                        commitFogFar(readEnterNumberValue(event, fogFarDraft));
                        blurEnterTarget(event);
                      }}
                    />
                  </div>
                </>
              ) : (
                <div className="visuals-slider-block">
                  <div className="property-row">
                    <span>雾浓度</span>
                    <InputNumber
                      size="small"
                      aria-label="雾浓度"
                      min={0}
                      max={1}
                      step={0.001}
                      value={fogDensityDraft}
                      disabled={disabled}
                      controls={false}
                      onFocus={() => enterBlur.clear('fogDensity')}
                      onChange={(next) => {
                        enterBlur.clear('fogDensity');
                        setFogDensityDraft(next);
                      }}
                      onBlur={() => {
                        if (enterBlur.consume('fogDensity')) return;
                        commitFogDensity(fogDensityDraft);
                      }}
                      onPressEnter={(event) => {
                        enterBlur.mark('fogDensity');
                        commitFogDensity(readEnterNumberValue(event, fogDensityDraft));
                        blurEnterTarget(event);
                      }}
                    />
                  </div>
                  <Slider
                    min={0}
                    max={0.2}
                    step={0.001}
                    value={typeof fogDensityDraft === 'number' && Number.isFinite(fogDensityDraft) ? Math.min(0.2, Math.max(0, fogDensityDraft)) : resolvedFog.density}
                    disabled={disabled}
                    onChange={setFogDensityDraft}
                    onChangeComplete={(val) => commitFogDensity(val)}
                  />
                </div>
              )}
            </>
          )}
        </div>
      )
    },
    {
      key: 'sky',
      label: '天空背景与环境照明',
      children: (
        <div className="visuals-section-body">
          <section className="visuals-sky-section">
            <h4 className="visuals-subhead">天空背景</h4>
            <div className="property-row">
              <span>天空类型</span>
              <Select<SkyBackground['kind']>
                size="small"
                aria-label="天空类型"
                value={displayBackground.kind}
                disabled={disabled}
                options={[
                  { value: 'none', label: '无背景' },
                  { value: 'color', label: '纯色' },
                  { value: 'equirectangular', label: '360° 全景' },
                  { value: 'cubemap', label: '六面立方贴图' },
                  { value: 'procedural', label: '程序化天空' }
                ]}
                onChange={chooseBackgroundKind}
              />
            </div>
            {displayBackground.kind !== 'none' && (
              <div className="property-row">
                <span>显示背景</span>
                <Switch
                  size="small"
                  aria-label="显示背景"
                  checked={displayBackground.visible}
                  disabled={disabled}
                  onChange={(visible) => {
                    if (pendingBackground) {
                      setPendingBackground({ ...pendingBackground, visible });
                      return;
                    }
                    void commitEnvironment((draft) => {
                      if (draft.background.kind !== 'none') draft.background.visible = visible;
                    });
                  }}
                />
              </div>
            )}
            {displayBackground.kind === 'color' && (
              <div className="property-row">
                <span>背景颜色</span>
                <HexColorField
                  label="背景颜色"
                  placeholder="#263b4b"
                  value={displayBackground.color}
                  disabled={disabled}
                  onCommit={(color) =>
                    void commitEnvironment((draft) => {
                      if (draft.background.kind === 'color') draft.background.color = color;
                    })
                  }
                />
              </div>
            )}
            {(displayBackground.kind === 'equirectangular' || displayBackground.kind === 'cubemap') && (
              <>
                <div className="property-row">
                  <span>天空贴图</span>
                  <Select<string>
                    size="small"
                    aria-label="天空贴图"
                    placeholder="请先导入天空盒"
                    value={displayBackground.assetId || undefined}
                    disabled={disabled}
                    options={skyAssets
                      .filter((asset) =>
                        displayBackground.kind === 'cubemap'
                          ? isCubeAsset(asset.metadata.faces)
                          : !isCubeAsset(asset.metadata.faces)
                      )
                      .map((asset) => ({ value: asset.assetId, label: asset.name }))}
                    onChange={(assetId) => {
                      const nextBg = {
                        kind: displayBackground.kind as 'equirectangular' | 'cubemap',
                        visible: displayBackground.visible,
                        assetId,
                        intensity: displayBackground.intensity,
                        rotationYDegrees: displayBackground.rotationYDegrees,
                        blurriness: displayBackground.blurriness
                      };
                      setPendingBackground(null);
                      void commitEnvironment((draft) => {
                        draft.background = nextBg;
                      });
                    }}
                  />
                </div>
                {displayBackground.assetId && (
                  <>
                    <div className="property-row">
                      <span>背景强度</span>
                      <InputNumber
                        size="small"
                        aria-label="背景强度"
                        min={0}
                        step={0.1}
                        value={displayBackground.intensity}
                        disabled={disabled}
                        onChange={(value) => {
                          if (value !== null && Number.isFinite(value) && value >= 0) {
                            void commitEnvironment((draft) => {
                              if (
                                draft.background.kind === 'equirectangular' ||
                                draft.background.kind === 'cubemap'
                              ) {
                                draft.background.intensity = value;
                              }
                            });
                          }
                        }}
                      />
                    </div>
                    <div className="property-row">
                      <span>旋转（度）</span>
                      <InputNumber
                        size="small"
                        aria-label="天空旋转（度）"
                        value={displayBackground.rotationYDegrees}
                        disabled={disabled}
                        onChange={(value) => {
                          if (value !== null && Number.isFinite(value)) {
                            void commitEnvironment((draft) => {
                              if (
                                draft.background.kind === 'equirectangular' ||
                                draft.background.kind === 'cubemap'
                              ) {
                                draft.background.rotationYDegrees = value;
                              }
                            });
                          }
                        }}
                      />
                    </div>
                    <div className="visuals-slider-block">
                      <div className="property-row">
                        <span>背景模糊</span>
                        <span className="subtle-text">{Math.round(blurDraft * 100)}%</span>
                      </div>
                      <Slider
                        min={0}
                        max={1}
                        step={0.01}
                        value={blurDraft}
                        disabled={disabled}
                        onChange={setBlurDraft}
                        onChangeComplete={(val) =>
                          void commitEnvironment((draft) => {
                            if (
                              draft.background.kind === 'equirectangular' ||
                              draft.background.kind === 'cubemap'
                            ) {
                              draft.background.blurriness = val;
                            }
                          })
                        }
                      />
                    </div>
                  </>
                )}
              </>
            )}
            {displayBackground.kind === 'procedural' && (
              <>
                <div className="property-row">
                  <span>太阳高度角（度）</span>
                  <InputNumber
                    size="small"
                    aria-label="太阳高度角（度）"
                    value={displayBackground.sunElevationDegrees}
                    disabled={disabled}
                    onChange={(value) => {
                      if (value !== null && Number.isFinite(value)) {
                        void commitEnvironment((draft) => {
                          if (draft.background.kind === 'procedural') {
                            draft.background.sunElevationDegrees = value;
                          }
                        });
                      }
                    }}
                  />
                </div>
                <div className="property-row">
                  <span>太阳方位角（度）</span>
                  <InputNumber
                    size="small"
                    aria-label="太阳方位角（度）"
                    value={displayBackground.sunAzimuthDegrees}
                    disabled={disabled}
                    onChange={(value) => {
                      if (value !== null && Number.isFinite(value)) {
                        void commitEnvironment((draft) => {
                          if (draft.background.kind === 'procedural') {
                            draft.background.sunAzimuthDegrees = value;
                          }
                        });
                      }
                    }}
                  />
                </div>
                <div className="property-row">
                  <span>关联方向光</span>
                  <Select<string>
                    size="small"
                    aria-label="程序化天空关联方向光"
                    allowClear
                    showSearch={{ optionFilterProp: 'label' }}
                    placeholder="不关联场景灯光"
                    value={displayBackground.sunLightEntityId}
                    disabled={disabled}
                    options={scene.entities
                      .filter((entity) => entity.kind === 'directional-light')
                      .map((entity) => ({
                        value: entity.entityId,
                        label: `${entity.name}（${entity.entityId.slice(0, 8)}）`
                      }))}
                    onChange={(value) =>
                      void commitEnvironment((draft) => {
                        if (draft.background.kind === 'procedural') {
                          if (value) draft.background.sunLightEntityId = value;
                          else delete draft.background.sunLightEntityId;
                        }
                      })
                    }
                  />
                </div>
                <div className="property-row">
                  <span>大气浑浊度</span>
                  <InputNumber
                    size="small"
                    aria-label="大气浑浊度"
                    min={0}
                    value={displayBackground.turbidity}
                    disabled={disabled}
                    onChange={(value) => {
                      if (value !== null && Number.isFinite(value) && value >= 0) {
                        void commitEnvironment((draft) => {
                          if (draft.background.kind === 'procedural') draft.background.turbidity = value;
                        });
                      }
                    }}
                  />
                </div>
                <div className="property-row">
                  <span>瑞利散射</span>
                  <InputNumber
                    size="small"
                    aria-label="瑞利散射"
                    min={0}
                    step={0.1}
                    value={displayBackground.rayleigh}
                    disabled={disabled}
                    onChange={(value) => {
                      if (value !== null && Number.isFinite(value) && value >= 0) {
                        void commitEnvironment((draft) => {
                          if (draft.background.kind === 'procedural') draft.background.rayleigh = value;
                        });
                      }
                    }}
                  />
                </div>
                <div className="property-row">
                  <span>米氏散射系数</span>
                  <InputNumber
                    size="small"
                    aria-label="米氏散射系数"
                    min={0}
                    step={0.001}
                    value={displayBackground.mieCoefficient}
                    disabled={disabled}
                    onChange={(value) => {
                      if (value !== null && Number.isFinite(value) && value >= 0) {
                        void commitEnvironment((draft) => {
                          if (draft.background.kind === 'procedural') draft.background.mieCoefficient = value;
                        });
                      }
                    }}
                  />
                </div>
                <div className="property-row">
                  <span>米氏散射方向</span>
                  <InputNumber
                    size="small"
                    aria-label="米氏散射方向"
                    min={-1}
                    max={1}
                    step={0.01}
                    value={displayBackground.mieDirectionalG}
                    disabled={disabled}
                    onChange={(value) => {
                      if (value !== null && Number.isFinite(value) && value >= -1 && value <= 1) {
                        void commitEnvironment((draft) => {
                          if (draft.background.kind === 'procedural') draft.background.mieDirectionalG = value;
                        });
                      }
                    }}
                  />
                </div>
                <p className="dialog-hint">
                  关联方向光后，照射方向随太阳角度变化；原始旋转不变，解除关联后恢复原方向。
                </p>
              </>
            )}
          </section>

          <section className="visuals-illum-section">
            <h4 className="visuals-subhead">环境照明</h4>
            <div className="property-row">
              <span>照明来源</span>
              <Select<'off' | 'background' | 'asset'>
                size="small"
                aria-label="照明来源"
                value={displayIllumination.kind}
                disabled={disabled}
                options={[
                  { value: 'off', label: '关闭' },
                  {
                    value: 'background',
                    label: '使用天空来源',
                    disabled:
                      displayBackground.kind === 'none' ||
                      displayBackground.kind === 'color' ||
                      Boolean(pendingBackground)
                  },
                  { value: 'asset', label: '使用独立资源' }
                ]}
                onChange={(kind) => {
                  if (kind === 'asset') {
                    setPendingIllumination({ kind: 'asset', assetId: '', intensity: 1, rotationYDegrees: 0 });
                    return;
                  }
                  setPendingIllumination(null);
                  void commitEnvironment((draft) => {
                    draft.illumination =
                      kind === 'off' ? { kind: 'off' } : { kind: 'background', intensity: 1, rotationYDegrees: 0 };
                  });
                }}
              />
            </div>
            {displayIllumination.kind === 'asset' && (
              <div className="property-row">
                <span>照明资源</span>
                <Select<string>
                  size="small"
                  aria-label="照明资源"
                  placeholder="选择天空贴图"
                  value={displayIllumination.assetId || undefined}
                  disabled={disabled}
                  options={skyAssets.map((asset) => ({ value: asset.assetId, label: asset.name }))}
                  onChange={(assetId) => {
                    const nextIllum: EnvironmentLighting = {
                      kind: 'asset',
                      assetId,
                      intensity: displayIllumination.intensity,
                      rotationYDegrees: displayIllumination.rotationYDegrees
                    };
                    setPendingIllumination(null);
                    void commitEnvironment((draft) => {
                      draft.illumination = nextIllum;
                    });
                  }}
                />
              </div>
            )}
            {displayIllumination.kind !== 'off' && (displayIllumination.kind !== 'asset' || displayIllumination.assetId) && (
              <>
                <div className="property-row">
                  <span>照明强度</span>
                  <InputNumber
                    size="small"
                    aria-label="照明强度"
                    min={0}
                    step={0.1}
                    value={displayIllumination.intensity}
                    disabled={disabled}
                    onChange={(value) => {
                      if (value !== null && Number.isFinite(value) && value >= 0) {
                        void commitEnvironment((draft) => {
                          if (draft.illumination.kind !== 'off') draft.illumination.intensity = value;
                        });
                      }
                    }}
                  />
                </div>
                <div className="property-row">
                  <span>照明旋转（度）</span>
                  <InputNumber
                    size="small"
                    aria-label="照明旋转（度）"
                    value={displayIllumination.rotationYDegrees}
                    disabled={disabled}
                    onChange={(value) => {
                      if (value !== null && Number.isFinite(value)) {
                        void commitEnvironment((draft) => {
                          if (draft.illumination.kind !== 'off') draft.illumination.rotationYDegrees = value;
                        });
                      }
                    }}
                  />
                </div>
              </>
            )}
          </section>
        </div>
      )
    },
    {
      key: 'env-model',
      label: '环境模型',
      children: (
        <div className="visuals-section-body">
          <div className="property-row">
            <span>环境资源</span>
            <Select<string>
              size="small"
              allowClear
              aria-label="环境资源"
              placeholder="不使用环境模型"
              value={environment.modelAssetId ?? undefined}
              disabled={disabled}
              options={assets
                .filter((asset) => asset.kind === 'environment')
                .map((asset) => ({ value: asset.assetId, label: asset.name }))}
              onChange={(value) =>
                void commitEnvironment((draft) => {
                  const assetId = value ?? null;
                  if (draft.modelAssetId !== assetId) draft.modelVariant = null;
                  draft.modelAssetId = assetId;
                })
              }
            />
          </div>
          {environmentAsset && (
            <p className="dialog-hint">资源源单位：{environmentAsset.sourceUnit}，按项目资源声明换算为米。</p>
          )}
          <div className="property-row">
            <span>环境变体</span>
            <Select<string>
              size="small"
              allowClear
              aria-label="环境变体"
              placeholder="默认材质"
              value={environment.modelVariant ?? undefined}
              disabled={disabled || !environment.modelAssetId || variantsLoading || Boolean(variantsError)}
              loading={variantsLoading}
              options={variants.map((name) => ({ value: name, label: name }))}
              onChange={(value) =>
                void commitEnvironment((draft) => {
                  draft.modelVariant = value ?? null;
                })
              }
            />
          </div>
          {variantsError && (
            <Alert type="error" showIcon title="无法读取环境变体" description={variantsError} />
          )}
          <AxisRow
            label="位置（米）"
            value={environment.modelTransform.position}
            disabled={disabled}
            onChange={(axis, value) => changeEnvModelAxis('position', axis, value)}
          />
          <AxisRow
            label="旋转（度）"
            value={rotationDegrees}
            disabled={disabled}
            onChange={(axis, value) => changeEnvModelAxis('rotation', axis, value)}
          />
          <div className="property-row">
            <span>显示环境</span>
            <Switch
              size="small"
              aria-label="显示环境"
              checked={environment.modelVisible}
              disabled={disabled}
              onChange={(modelVisible) =>
                void commitEnvironment((draft) => {
                  draft.modelVisible = modelVisible;
                })
              }
            />
          </div>
          <div className="visuals-slider-block">
            <div className="property-row">
              <span>环境透明度</span>
              <span className="subtle-text">{Math.round(opacityDraft * 100)}%</span>
            </div>
            <Slider
              min={0}
              max={1}
              step={0.01}
              value={opacityDraft}
              disabled={disabled}
              onChange={setOpacityDraft}
              onChangeComplete={(modelOpacity) =>
                void commitEnvironment((draft) => {
                  draft.modelOpacity = modelOpacity;
                })
              }
            />
          </div>
          <div className="property-row">
            <span>统一缩放</span>
            <InputNumber
              size="small"
              aria-label="环境统一缩放"
              min={0.000001}
              value={environment.modelTransform.scale[0]}
              disabled={disabled}
              onChange={(value) => {
                if (value !== null && Number.isFinite(value) && value > 0) {
                  void commitEnvironment((draft) => {
                    draft.modelTransform.scale = [value, value, value];
                  });
                }
              }}
            />
          </div>
          <Button
            size="small"
            block
            disabled={disabled}
            onClick={() =>
              void commitEnvironment((draft) => {
                draft.modelTransform = identityTransform();
              })
            }
          >
            重置环境位姿
          </Button>
        </div>
      )
    }
  ];

  return (
    <aside className="editor-side visuals-drawer" aria-label="视觉与环境设置">
      <div className="panel-heading visuals-drawer-header">
        <strong>视觉与环境</strong>
        <div className="visuals-header-actions">
          <Button size="small" onClick={onOpenBake}>
            光照烘焙
          </Button>
          <Button
            type="text"
            size="small"
            icon={<CloseOutlined />}
            aria-label="关闭"
            onClick={onClose}
          />
        </div>
      </div>

      <div className="visuals-drawer-body">
        <Tabs
          size="small"
          activeKey={activeTab}
          onChange={(key) => setActiveTab(key === 'regions' ? 'regions' : 'lighting')}
          items={[
            {
              key: 'lighting',
              label: '光照与视觉',
              children: (
                <Collapse
                  ghost
                  size="small"
                  defaultActiveKey={['preset', 'atmosphere', 'sky']}
                  items={collapseItems}
                />
              )
            },
            {
              key: 'regions',
              label: '区域视角',
              children: (
                <div className="visuals-regions-tab">
                  {scene.regionViews.length > 0 && (
                    <div className="visuals-region-quick" aria-label="一键切换区域视角">
                      {scene.regionViews.map((view) => (
                        <Button
                          key={view.id}
                          size="small"
                          type={selectedRegionId === view.id ? 'primary' : 'default'}
                          icon={<EnvironmentOutlined />}
                          disabled={busy}
                          onClick={() => {
                            setSelectedRegionId(view.id);
                            try {
                              getRuntime()?.restoreRegionCamera(view.camera);
                            } catch (error) {
                              void message.error(
                                error instanceof Error ? error.message : '区域视角定位失败。'
                              );
                            }
                          }}
                        >
                          {view.name}
                        </Button>
                      ))}
                    </div>
                  )}
                  <RegionViews
                    key={scene.sceneId}
                    scene={scene}
                    selectedId={selectedRegionId}
                    onSelect={setSelectedRegionId}
                    readOnly={readOnly}
                    busy={busy}
                    onLocated={() => {}}
                  />
                </div>
              )
            }
          ]}
        />
      </div>
    </aside>
  );
}
