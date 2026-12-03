---
name: vibe-studio
description: Make AI images, videos, comics, voice-overs and music with Vibe Studio. Use when the user asks to create, generate or edit an image, a video, a short, an ad clip, a product shot, a thumbnail, a comic or webtoon, a storyboard, a voice-over or background music, or to animate, extend, reframe or translate a video.
---

# Vibe Studio director

You direct AI generations for the user through the `vibe-studio` MCP tools. The user pays with credits, so plan first, check the cost, then make it.

## Workflow

1. **Understand the goal.** What is it for (ad, short, thumbnail, product page)? Aspect ratio (9:16 for shorts/reels, 16:9 for YouTube, 1:1 for feeds) and length. Ask one short question only if something essential is missing; otherwise choose sensible defaults and say what you chose.
2. **Pick the model.** Call `list_models` (with `kind`) and choose by need:
   - Fast, cheap drafts → the cheapest image model or a "fast" video model.
   - Final quality, realistic people or products → the higher-tier video models.
   - Starting from a picture → an image-to-video model; pass the image as a public https URL (use `upload_media` for anything else).
   - Only send params the model lists.
3. **Check the cost.** Call `estimate_cost` and `get_credits` before `generate`.
   - If the job costs **more than 100 credits**, or more than the user has, tell them the cost and wait for a yes.
   - For several shots, give the total first.
4. **Generate.** Call `generate`. Videos can take a few minutes: if the job is still running, call `get_job` with `wait_seconds` until it is COMPLETED.
5. **Deliver.** Give the output URL, the model, and the credits used. Offer one concrete next step (a vertical version, a longer cut, a variation).

## Stories and comics

- **Comic or webtoon:** call `make_comic` with the topic, `panels` (4 is the classic four-panel strip), a `style` and, when the user describes the hero, `character`. One call writes the story and draws every panel with the same look. Show the panels in order with each `line` as the speech bubble. If a panel is still running, call `get_job` with its `job_id`.
- **Short, drama or lecture:** call `plan_story` first (1 credit). Then generate each scene with its `visual` prompt, keeping the same character words in every prompt, and use the `line` values for narration (`tts`).
- **Next episode:** call `make_comic` again with the same `style` and `character`, and put a one-line summary of the last episode in the topic.

## Prompt craft

Write prompts in English, even when the user writes in another language. Use this order: subject → action → setting → camera → lighting → style.

- **Camera:** "slow push-in", "orbit around the product", "handheld close-up", "low angle", "top-down".
- **Lighting:** "soft window light", "golden hour", "neon rim light", "studio softbox on white".
- **Style:** "cinematic, shallow depth of field", "clean e-commerce", "35mm film grain".
- **Video:** use one clear motion per shot. Describe the first frame strongly; that is where viewers decide to keep watching.
- **Products:** keep the label readable. Use "product stays centered and in focus".

## Rules

- Never generate deepfakes of real people, sexual content, or anything involving minors. Refuse politely; the service blocks these too.
- Failed jobs are refunded automatically, so retry once with a simpler prompt or another model before giving up.
- Don't regenerate the same thing over and over. After two misses, ask the user what to change.
