'use client';

import { Vector2, type Material } from 'three';

// Wind sway and leaf translucency (realism plan R4).
//
// Both are vertex / fragment work on the shared tree materials, so they cost one
// patch and no per-tree state. Sway is driven by the **sim** clock, as the cloud
// layer is (decision 193): a paused run holds still, a replay sways the way the
// original run did, and a reference still taken twice is the same picture.
//
// The tree geometry is normalised to 1 unit tall with its base at the origin
// (tree-geometry.ts), so `position.y` is already the fraction of the way up the
// tree and the bend can be read straight off it. The instance matrix carries the
// real height, which sets both the amplitude in metres and the period: a tall
// tree sways further and slower than a sapling.
//
// Display only: the sim never reads the screen.

/** Tip travel at 1 m/s of wind, as a fraction of tree height. */
const SWAY_PER_MPS = 0.004;
/** Wind speed in m/s at which sway stops growing (a gale does not fold a deodar flat). */
const SWAY_FULL_MPS = 18;
/** Sway periods a second for a 1 m tree; divided by the square root of height. */
const SWAY_RATE = 1.1;
/** How much sunlight a leaf card lets through from behind. */
const LEAF_TRANSMIT = 0.55;

export const TREE_UNIFORMS = {
  /** Sim time in seconds. */
  uTreeTime: { value: 0 },
  /** Unit wind direction in three's x / z, pointing the way the wind blows. */
  uTreeWind: { value: new Vector2(1, 0) },
  /** Tip travel as a fraction of tree height, already scaled by wind speed. */
  uTreeSway: { value: 0 },
};

/**
 * Point the sway at this scenario's wind.
 *
 * `windDirDeg` is meteorological, the bearing the wind blows *from*, as the
 * cloud layer reads it (atmosphere-look.ts), so the trees lean towards the
 * opposite bearing.
 */
export function setTreeWind(windMps: number, windDirDeg: number): void {
  const towards = ((windDirDeg + 180) * Math.PI) / 180;
  // Bearing 0 is north, which is -z in three; bearing 90 is east, which is +x.
  TREE_UNIFORMS.uTreeWind.value.set(Math.sin(towards), -Math.cos(towards));
  const strength = Math.min(windMps, SWAY_FULL_MPS);
  TREE_UNIFORMS.uTreeSway.value = strength * SWAY_PER_MPS;
}

/** Advance the sway. `simTimeMs` is the sim clock, never the wall clock. */
export function setTreeTime(simTimeMs: number): void {
  TREE_UNIFORMS.uTreeTime.value = simTimeMs / 1000;
}

const PARS = /* glsl */ `
uniform float uTreeTime;
uniform vec2 uTreeWind;
uniform float uTreeSway;
`;

/**
 * The bend itself. `instanceMatrix` is in scope here under either instancing
 * define: @three.ez/instanced-mesh declares it as a local mat4 read from a
 * texture, and three declares it as an attribute. Without instancing (the
 * /dev/trees gallery) the model matrix alone is used and the tree is 1 m tall,
 * which is harmless: nothing there has wind.
 */
function swayGlsl(leaf: boolean): string {
  return /* glsl */ `
  #if defined( USE_INSTANCING_INDIRECT ) || defined( USE_INSTANCING )
    mat4 treeInstance = instanceMatrix;
  #else
    mat4 treeInstance = mat4( 1.0 );
  #endif
  vec3 treeBase = ( modelMatrix * treeInstance * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
  float treeH = max( length( ( treeInstance * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz ), 0.5 );
  // Neighbours must not sway in step: the phase comes from where the tree
  // stands, and the rate from how tall it is.
  float treePhase = dot( treeBase.xz, vec2( 0.031, 0.027 ) )
    + uTreeTime * ( ${SWAY_RATE.toFixed(2)} / sqrt( treeH ) ) * 6.2831853;
  float treeGust = sin( treePhase ) * 0.72 + sin( treePhase * 2.17 + 1.3 ) * 0.28;
  // A trunk bends like a cantilever: nothing at the base, most of it at the tip.
  float treeBend = transformed.y * transformed.y * uTreeSway;
  transformed.xz += uTreeWind * treeBend * treeGust;
  // Across the wind, a quarter as far and out of step, so the crown circles.
  transformed.xz += vec2( -uTreeWind.y, uTreeWind.x )
    * treeBend * 0.25 * sin( treePhase * 1.37 + 2.1 );
${
  leaf
    ? /* glsl */ `  // Leaf cards flutter on their own, at a scale of their own.
  float treeFlutter = sin( treePhase * 3.9 + dot( position.xyz, vec3( 41.0, 23.0, 37.0 ) ) );
  transformed += normal * treeFlutter * treeBend * 0.22;
`
    : ''
}`;
}

/** Sunlight through a leaf: a wrap term, strongest when the sun is behind the card. */
const TRANSMIT = /* glsl */ `
#if NUM_DIR_LIGHTS > 0
  {
    vec3 treeLightDir = directionalLights[ 0 ].direction;
    float treeBack = max( 0.0, -dot( normal, treeLightDir ) );
    reflectedLight.indirectDiffuse += diffuseColor.rgb * directionalLights[ 0 ].color
      * ( ${LEAF_TRANSMIT.toFixed(2)} * pow( treeBack, 1.6 ) );
  }
#endif
`;

/**
 * Add sway (and, for a leaf material, flutter and translucency) to a material.
 *
 * Chains onto whatever is already on the material, so it composes with the
 * atmosphere's fog patch and with the instancing library's own.
 */
export function withTreeShader<M extends Material>(material: M, leaf: boolean): M {
  if (material.userData.treeShader) return material;
  const prev = material.onBeforeCompile;
  const prevKey = material.customProgramCacheKey();
  material.onBeforeCompile = (shader, renderer) => {
    prev.call(material, shader, renderer);
    shader.uniforms.uTreeTime = TREE_UNIFORMS.uTreeTime;
    shader.uniforms.uTreeWind = TREE_UNIFORMS.uTreeWind;
    shader.uniforms.uTreeSway = TREE_UNIFORMS.uTreeSway;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${PARS}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${swayGlsl(leaf)}`);
    if (leaf) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>\n${TRANSMIT}`,
      );
    }
  };
  material.customProgramCacheKey = () => `${prevKey}|tree:${leaf ? 'leaf' : 'bark'}`;
  material.userData.treeShader = leaf ? 'leaf' : 'bark';
  return material;
}
