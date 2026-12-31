import { Languages } from 'lucide-react'
import { changePref, usePreferences } from './preferences.ts'
export function LanguageMenu() {
  const { language } = usePreferences()
  return (
    <label className="language-menu">
      <Languages size={18} aria-hidden />
      <span>{language === 'zh' ? '简中' : language === 'tw' ? '繁中' : 'EN'}</span>
      <select
        aria-label="语言 / Language"
        value={language}
        onChange={(e) => changePref({ language: e.target.value as typeof language })}
      >
        <option value="zh">简体中文</option>
        <option value="tw">繁體中文</option>
        <option value="en">English</option>
      </select>
    </label>
  )
}
