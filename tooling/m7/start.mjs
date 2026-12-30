import process from 'node:process'

process.env.DINEHALO_ENV = 'm7'
process.env.STORE_PORT ??= '4370'
console.log('M7 模拟门店 · 仅限虚构测试数据 · 无真实扣款或打印')
await import('../../apps/store-core/dist/main.js')
