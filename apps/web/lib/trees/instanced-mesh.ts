'use client';

import { InstancedMesh2 } from '@three.ez/instanced-mesh';
import { ShaderChunk } from 'three';

// @three.ez/instanced-mesh, with one of its global shader patches put right
// (realism plan R4b).
//
// Importing the library rewrites several of three's shader chunks for every
// material in the app, not only its own. One of those rewrites is wrong for
// anything else: it replaces `gl_InstanceID` with `instanceIndex` throughout
// `morphinstance_vertex`, and `instanceIndex` exists only under the library's
// own `USE_INSTANCING_INDIRECT`. A plain three `InstancedMesh` with morph
// targets -- the birds' wingbeat and the rotor discs in
// `components/sim/contact-model-mesh.tsx` -- then fails to compile its vertex
// shader and draws nothing. The library's own source carries a "TODO FIX don't
// override like this" on the line.
//
// The fix is to keep both forms and let the preprocessor choose. Reversing the
// library's own substitution recovers three's original text exactly, so this
// stays correct if either project changes the chunk.
//
// Import InstancedMesh2 from here, never from the package, so the patch is
// always applied before anything compiles a shader.

// three's own types do not list this chunk, which is part of why the library
// could replace it without anything noticing.
const chunks = ShaderChunk as unknown as Record<string, string | undefined>;
const indirect = chunks.morphinstance_vertex;
if (indirect?.includes('instanceIndex') && !indirect.includes('USE_INSTANCING_INDIRECT')) {
  const direct = indirect.replaceAll('instanceIndex', 'gl_InstanceID');
  chunks.morphinstance_vertex = `#ifdef USE_INSTANCING_INDIRECT\n${indirect}\n#else\n${direct}\n#endif\n`;
}

export { InstancedMesh2 };
