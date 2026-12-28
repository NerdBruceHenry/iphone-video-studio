import type { FilterName, Visual } from './model';
import { dims, type Drawable } from './media';

export const FILTERS: { id: FilterName; name: string; css: string }[] = [
  { id: 'none', name: '原片', css: 'none' },
  { id: 'cinema', name: '电影', css: 'contrast(1.12) saturate(.85)' },
  { id: 'warm', name: '暖阳', css: 'sepia(.25) saturate(1.15)' },
  { id: 'cool', name: '清冷', css: 'saturate(.9) hue-rotate(15deg)' },
  { id: 'film', name: '胶片', css: 'sepia(.18) contrast(.9)' },
  { id: 'mono', name: '黑白', css: 'grayscale(1) contrast(1.1)' },
  { id: 'vivid', name: '鲜明', css: 'saturate(1.4) contrast(1.08)' },
  { id: 'sunset', name: '落日', css: 'sepia(.35) saturate(1.3)' },
  { id: 'forest', name: '森林', css: 'saturate(.9) hue-rotate(-10deg)' },
];

const PRESETS: Record<FilterName, { b: number; c: number; s: number; w: number; fade: number; tint: [number, number, number] }> = {
  none: { b: 0, c: 0, s: 0, w: 0, fade: 0, tint: [0, 0, 0] },
  cinema: { b: -0.02, c: 0.16, s: -0.15, w: 0.05, fade: 0.02, tint: [-0.01, 0.01, 0.025] },
  warm: { b: 0.03, c: 0.03, s: 0.12, w: 0.45, fade: 0, tint: [0, 0, 0] },
  cool: { b: 0.01, c: 0.05, s: -0.08, w: -0.45, fade: 0, tint: [0, 0, 0] },
  film: { b: 0.02, c: -0.12, s: -0.2, w: 0.2, fade: 0.08, tint: [0.01, 0.005, -0.01] },
  mono: { b: 0, c: 0.12, s: -1, w: 0, fade: 0, tint: [0, 0, 0] },
  vivid: { b: 0.01, c: 0.1, s: 0.4, w: 0, fade: 0, tint: [0, 0, 0] },
  sunset: { b: 0.02, c: 0.08, s: 0.25, w: 0.7, fade: 0, tint: [0.04, -0.01, 0.02] },
  forest: { b: -0.01, c: 0.06, s: -0.1, w: -0.1, fade: 0.02, tint: [-0.02, 0.035, 0] },
};

class ColorProcessor {
  canvas: HTMLCanvasElement;
  gl: WebGLRenderingContext | null = null;
  program: WebGLProgram | null = null;
  texture: WebGLTexture | null = null;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.init();
    this.canvas.addEventListener('webglcontextlost', e => {
      e.preventDefault();
      this.gl = null;
    });
    this.canvas.addEventListener('webglcontextrestored', () => this.init());
  }

  init() {
    const gl = this.canvas.getContext('webgl', { premultipliedAlpha: false, preserveDrawingBuffer: true, alpha: true });
    if (!gl) return;
    this.gl = gl;
    const vs = `attribute vec2 p; varying vec2 uv;
      void main(){ uv=vec2((p.x+1.0)/2.0,(1.0-p.y)/2.0); gl_Position=vec4(p,0.0,1.0); }`;
    const fs = `precision mediump float; varying vec2 uv; uniform sampler2D tex;
      uniform vec4 adj; uniform vec4 extra;
      void main(){
        vec4 col=texture2D(tex,uv);
        vec3 c=col.rgb;
        c+=adj.x*0.5;
        c=(c-0.5)*(1.0+adj.y)+0.5;
        float l=dot(c,vec3(0.299,0.587,0.114));
        c=mix(vec3(l),c,1.0+adj.z);
        c.r+=adj.w*0.10;
        c.b-=adj.w*0.10;
        c+=extra.xyz;
        c=c*(1.0-extra.w)+extra.w;
        gl_FragColor=vec4(clamp(c,0.0,1.0),col.a);
      }`;
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    gl.useProgram(p);
    this.program = p;
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(p, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  }

  process(src: Drawable, v: Visual): Drawable {
    const gl = this.gl;
    if (!gl || !this.program) return src;
    const [w, h] = dims(src);
    if (!w || !h) return src;
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.program);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src as TexImageSource);
    const p = PRESETS[v.filter] || PRESETS.none;
    gl.uniform4f(
      gl.getUniformLocation(this.program, 'adj'),
      v.brightness + p.b,
      v.contrast + p.c,
      Math.max(-1, v.saturation + p.s),
      v.warmth + p.w,
    );
    gl.uniform4f(gl.getUniformLocation(this.program, 'extra'), p.tint[0], p.tint[1], p.tint[2], p.fade);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return this.canvas;
  }
}

let processor: ColorProcessor | null = null;

export function applyColor(src: Drawable, v: Visual): Drawable {
  if (v.filter === 'none' && !v.brightness && !v.contrast && !v.saturation && !v.warmth) return src;
  if (!processor) processor = new ColorProcessor();
  return processor.process(src, v);
}
