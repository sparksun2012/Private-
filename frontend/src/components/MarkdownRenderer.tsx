import ReactMarkdown from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'

interface Props {
  content: string
  className?: string
  onWikilinkClick?: (target: string) => void
}

/**
 * 渲染支持 Obsidian [[双链]] 标记、GFM 表格与 KaTeX 数学公式的 Markdown 内容
 */
export function MarkdownRenderer({ content, className = '', onWikilinkClick }: Props) {
  // 将 [[页面#标题|别名]] 预转换为可点击的内联样式锚点标记
  const normalized = (content || '').replace(
    /\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|([^\]]+))?\]\]/g,
    (_m, target: string, alias?: string) => {
      const label = (alias || target).trim()
      const cleanTarget = target.trim()
      return `[⟪${label}⟫](#wikilink:${encodeURIComponent(cleanTarget)})`
    },
  )

  return (
    <div className={`markdown-body text-sm leading-7 ${className}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        components={{
          a({ href, children, ...props }) {
            if (href && href.startsWith('#wikilink:')) {
              const target = decodeURIComponent(href.replace('#wikilink:', ''))
              return (
                <button
                  type="button"
                  onClick={() => onWikilinkClick?.(target)}
                  className="mx-0.5 inline-flex items-center rounded-md bg-jx-accentSoft px-1.5 py-0.5 text-xs font-medium text-jx-accentInk ring-1 ring-inset ring-brand-200 hover:opacity-85"
                  title={`Obsidian 双链：${target}`}
                >
                  {children}
                </button>
              )
            }
            return (
              <a
                href={href}
                target="_blank"
                rel="noreferrer"
                className="text-brand-600 underline hover:text-brand-700"
                {...props}
              >
                {children}
              </a>
            )
          },
        }}
      >
        {normalized}
      </ReactMarkdown>
    </div>
  )
}
