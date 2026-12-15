import { Camera, HalfFloatType, Scene, Vector2, WebGLRenderer, WebGLRenderTarget } from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { DEFAULT_BLOOM_SETTINGS } from '../../shared/schema';
import type { BloomSettings } from '../../shared/types';

export class PostProcessController {
  private settings: BloomSettings = { ...DEFAULT_BLOOM_SETTINGS };
  private width = 1;
  private height = 1;
  private composer: EffectComposer | null = null;
  private renderPass: RenderPass | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private outputPass: OutputPass | null = null;
  private disposed = false;

  constructor(
    private readonly renderer: WebGLRenderer,
    private readonly scene: Scene,
    private camera: Camera
  ) {}

  setSettings(bloom: BloomSettings): void {
    this.settings = { ...bloom };
    if (!this.settings.enabled) {
      this.disposeComposer();
      return;
    }
    if (this.bloomPass) {
      this.bloomPass.strength = this.settings.strength;
      this.bloomPass.radius = this.settings.radius;
      this.bloomPass.threshold = this.settings.threshold;
    }
  }

  setCamera(camera: Camera): void {
    this.camera = camera;
    if (this.renderPass) {
      this.renderPass.camera = camera;
    }
  }

  setSize(width: number, height: number): void {
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    if (this.composer) {
      this.composer.setPixelRatio(this.renderer.getPixelRatio());
      this.composer.setSize(this.width, this.height);
    }
  }

  render(): void {
    if (this.disposed) return;
    if (!this.settings.enabled) {
      this.renderer.render(this.scene, this.camera);
      return;
    }
    if (this.renderer.getContext().isContextLost()) return;
    const composer = this.ensureComposer();
    if (!composer) {
      this.renderer.render(this.scene, this.camera);
      return;
    }
    if (this.renderPass) this.renderPass.camera = this.camera;
    composer.render();
  }

  onContextLost(): void {
    this.disposeComposer();
  }

  onContextRestored(): void {
    this.disposeComposer();
    if (!this.disposed && this.settings.enabled && !this.renderer.getContext().isContextLost()) {
      this.ensureComposer();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disposeComposer();
  }

  private ensureComposer(): EffectComposer | null {
    if (this.composer) return this.composer;
    if (this.width <= 0 || this.height <= 0 || this.renderer.getContext().isContextLost()) return null;
    const pixelRatio = this.renderer.getPixelRatio();
    const targetWidth = Math.max(1, Math.round(this.width * pixelRatio));
    const targetHeight = Math.max(1, Math.round(this.height * pixelRatio));
    const samples = this.renderer.capabilities.isWebGL2
      ? Math.min(4, this.renderer.capabilities.maxSamples)
      : 0;
    const renderTarget = new WebGLRenderTarget(targetWidth, targetHeight, {
      type: HalfFloatType,
      samples
    });
    const composer = new EffectComposer(this.renderer, renderTarget);
    composer.setPixelRatio(pixelRatio);
    composer.setSize(this.width, this.height);
    const renderPass = new RenderPass(this.scene, this.camera);
    const bloomPass = new UnrealBloomPass(
      new Vector2(this.width, this.height),
      this.settings.strength,
      this.settings.radius,
      this.settings.threshold
    );
    const outputPass = new OutputPass();
    composer.addPass(renderPass);
    composer.addPass(bloomPass);
    composer.addPass(outputPass);
    this.composer = composer;
    this.renderPass = renderPass;
    this.bloomPass = bloomPass;
    this.outputPass = outputPass;
    return composer;
  }

  private disposeComposer(): void {
    if (this.renderPass) {
      this.renderPass.dispose();
      this.renderPass = null;
    }
    if (this.bloomPass) {
      this.bloomPass.dispose();
      this.bloomPass = null;
    }
    if (this.outputPass) {
      this.outputPass.dispose();
      this.outputPass = null;
    }
    if (this.composer) {
      this.composer.dispose();
      this.composer = null;
    }
  }
}
