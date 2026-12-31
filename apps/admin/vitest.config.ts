import { mergeConfig } from 'vitest/config';
import { unitConfig } from '../../vitest.shared.ts';

// Component tests (.test.tsx) run in jsdom; JSX follows tsconfig.json (`jsx: react-jsx`).
export default mergeConfig(unitConfig(['src/**/*.test.{ts,tsx}']), {
  // A slow CI runner takes 15 to 20 times as long as a laptop; Vitest's own 5 s is too short there.
  test: { environment: 'jsdom', testTimeout: 30_000 },
});
