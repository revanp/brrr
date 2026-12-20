const {buildSync}=require('esbuild')
const prod=process.argv.includes('--production')
buildSync({entryPoints:['ui/main.tsx'],bundle:true,outfile:'ui/bundle.js',loader:{'.woff2':'file','.woff':'file'},jsx:'automatic',minify:prod,define:{'process.env.NODE_ENV':JSON.stringify(prod?'production':'development')}})
buildSync({entryPoints:['desktop/main.ts','desktop/preload.ts'],bundle:true,platform:'node',external:['electron'],outdir:'desktop',outExtension:{'.js':'.cjs'}})
