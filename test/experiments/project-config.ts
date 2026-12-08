export const experimentCompilerOptions = {
  strict: true, module: "esnext", moduleResolution: "bundler", lib: ["es2022"], types: [],
};

export const sourceGlobConfig = {
  compilerOptions: experimentCompilerOptions,
  include: ["src/**/*.ts"],
};
