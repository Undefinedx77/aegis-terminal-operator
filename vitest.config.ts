import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      reporter: ['text-summary', 'text'],
      thresholds: {
        // the security boundary: the policy engine, the router and the session loop
        'src/policy/**': { lines: 95, branches: 95, functions: 95, statements: 95 },
        'src/router/**': { lines: 95, branches: 90, functions: 95, statements: 95 },
        'src/core/**': { lines: 90, branches: 85, functions: 90, statements: 90 },
      },
    },
  },
});
