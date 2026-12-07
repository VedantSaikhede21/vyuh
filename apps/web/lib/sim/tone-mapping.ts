import {
  ACESFilmicToneMapping,
  AgXToneMapping,
  NeutralToneMapping,
  NoToneMapping,
  type ToneMapping,
} from 'three';
import { atmosEnabled, toneChoice, type ToneChoice } from './atmosphere-switch';

// Tone curve for the 3D views (atmosphere step 3). The renderer applies it to
// the screen views; the EO picture, rendered linear into its own target, applies
// the same curve in its display shader. `?atmos=0` keeps the old ACES look.

const THREE_TONE: Record<ToneChoice, ToneMapping> = {
  AGX: AgXToneMapping,
  NEUTRAL: NeutralToneMapping,
  NONE: NoToneMapping,
};

/** The renderer's tone mapping. */
export function rendererToneMapping(): ToneMapping {
  return atmosEnabled() ? THREE_TONE[toneChoice()] : ACESFilmicToneMapping;
}

/** EO display shader curve: the old Narkowicz ACES fit, or the chosen one. */
export type EoCurve = 'ACES_FIT' | ToneChoice;

export function eoCurve(): EoCurve {
  return atmosEnabled() ? toneChoice() : 'ACES_FIT';
}
