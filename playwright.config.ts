import {defineConfig} from '@playwright/test'

export default defineConfig({
 testDir:'./e2e',
 fullyParallel:true,
 forbidOnly:!!process.env.CI,
 updateSnapshots:'none',
 use:{
  viewport:{width:1280,height:800},
  colorScheme:'light',
  reducedMotion:'reduce',
  trace:'retain-on-failure',
  screenshot:'only-on-failure',
 },
 projects:(['chromium','webkit','firefox'] as const).map(name=>({name,use:{browserName:name}})),
})
