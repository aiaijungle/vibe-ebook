# Vibe Studio for Claude Code

Make AI images, videos (Seedance, Kling, Veo, MiniMax), voice-overs and music from Claude Code with your Vibe Studio credits.

## Install

```
claude plugin marketplace add aiaijungle/vibe-ebook
claude plugin install vibe-studio@vibe-studio
```

Claude Code asks for your **Vibe Studio API key** (`vs_…`) during install. You can create one at
https://aiaijungle.github.io/vibe-ebook/studio/#/connect (sign up for 20 free credits).
The key is stored as a sensitive setting and is never written into the plugin files.

## What you get

- **MCP server `vibe-studio`** with 9 tools:
  - `list_models`
  - `get_credits`
  - `estimate_cost`
  - `generate`
  - `get_job`
  - `list_jobs`
  - `plan_story`: AI writes a storyboard for a comic, short, drama or lecture (1 credit)
  - `make_comic`: story plus every panel in one call, same style and main character (about 17 credits for 4 panels)
  - `upload_media`
- **Skill `vibe-studio`**, a director that plans shots, picks the model, checks the cost first (and asks before spending more than 100 credits), then writes camera- and lighting-aware prompts.

## Try it

> Make a 5-second vertical product video of a pink perfume bottle on wet black stone, slow orbit, neon rim light.

> Turn this photo into a 9:16 short: https://…/photo.jpg

> Make a 4-panel webtoon about a cat who secretly starts a YouTube channel.

## Links

- Studio: https://aiaijungle.github.io/vibe-ebook/studio/
- About and mission: https://aiaijungle.github.io/vibe-ebook/studio/about.html
- Pricing and FAQ: https://aiaijungle.github.io/vibe-ebook/studio/#/credits
- Privacy: https://aiaijungle.github.io/vibe-ebook/studio/legal.html?doc=privacy
- Contact: dev.janda@gmail.com
