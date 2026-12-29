import { createInterface } from 'node:readline'
import { startTrial } from './m4-trial.ts'
const args = process.argv.slice(2)
if (args.length && args.join(' ') !== '--open') throw Error('Expected --open or no arguments')
const trial = await startTrial(args.length ? 'open' : 'dinner')
console.log('DineHalo M4 · ' + (args.length ? '空桌试用' : '四人晚市 · A03 / A05 · $58.01'))
console.log(trial.url)
console.log(trial.dbPath)
console.log('输入 r 并回车重启 Store Core，输入 q 并回车结束试用。')
const input = createInterface({ input: process.stdin })
input.on('SIGINT', () => input.close())
try {
  for await (const line of input) {
    if (line.trim() === 'q') break
    if (line.trim() === 'r') {
      await trial.restart()
      console.log('Store Core 已重启 · ' + trial.url)
    }
  }
} finally {
  input.close()
  process.stdin.destroy()
  await trial.close()
  console.log('本轮试用已结束。')
}
