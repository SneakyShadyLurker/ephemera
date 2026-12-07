# ComfyUI workflow fixtures

`../workflows.ts` loads paired UI and API graphs for conversion and import
tests. All UI files are stock exports except the root version 1 example.

## Source

- ComfyUI commit `0df1646a9cd71d4c990a87014fb37797a2956ead`, no custom nodes.
- Frontend package `comfyui-frontend-package` 1.57.6.
- `<name>.ui.json`: Menu > File > Export, for stock exports. `<name>.api.json`:
  Menu > File > Export (API), from the same graph with nothing changed in between.
- `<name>.object_info.json`: server `/object_info` metadata only for classes
  used by the graph. Frontend-only nodes (`Reroute`, `PrimitiveNode`) and
  subgraph instances have no entry.
- `<name>.expect.json`: maps API IDs to UI execution IDs (`node` or
  `<instance>:<inner>`), explains omitted nodes, and gives each format's
  outcome. A refusal names its code and stage: conversion (`convert`) or the
  node allowlist (`gate`).

Every API file was accepted by that server's `POST /prompt` with no node
errors. Model files are generic placeholder names, prompts are generic text,
and every KSampler's `control_after_generate` is `randomize`.

## Edits to the exports

No exported file needed a value replaced; the repository formatter only
re-indented the JSON. Keep exports free of absolute paths, account or machine
names, and client or machine IDs. Generated workflow UUIDs and canvas metadata
(`ds` scale and offset, `frontendVersion`) are expected. The reroute example
also has `extra.reroutes` and `extra.linkExtensions`.

`sdxl-basic-v1.ui.json` derives from `sdxl-basic.ui.json` because frontend
1.57.6 exports root graphs as 0.4. Its nodes and paired API graph
(`sdxl-basic-v1.api.json`, matching `sdxl-basic.api.json`) are identical. Its
root follows the subgraph version 1 format: camel-case counters in `state`
and links as objects.

The two image-input fixtures (`qwen-edit-images` and `qwen21-dynamic`) refer
to `fixture.png`, a 16 by 16 image on the source server. The repository does
not include that image.

## Fixtures

| Fixture | Covers |
|---|---|
| `sdxl-basic` | Checkpoint, two text encoders, empty latent, KSampler, decode, a SaveImage and a PreviewImage; version 0.4 with tuple links |
| `sdxl-basic-v1` | The same graph at root version 1 with object links (hand-converted) |
| `flux-guidance` | UNET, dual CLIP and VAE loaders, FluxGuidance on the positive, ConditioningZeroOut as the negative |
| `subgraph-promoted` | Both encoders and the sampler in a subgraph instance (node 9, type a UUID), with text, seed and steps promoted; inner nodes run as `9:2`, `9:3`, `9:5`; the definition is version 1 with object links inside a version 0.4 root |
| `bypass-mute` | A bypassed LoraLoader (mode 4) whose links pass through to the checkpoint, and a muted text encoder (mode 2) left out |
| `reroute-primitive` | A legacy Reroute node on the model link, a PrimitiveNode supplying steps 24, and a native reroute in `extra.reroutes` |
| `hires-two-samplers` | Two KSamplers with LatentUpscaleBy 1.5 between them, the second at denoise 0.5 |
| `qwen-text` | TextEncodeQwenImageEdit with no image input and an empty latent; a success |
| `qwen-edit-images` | A LoadImage into TextEncodeQwenImageEdit; refused `reference_only` in both formats |
| `qwen21-dynamic` | TextEncodeQwenImage21 converts the two linked `images.image_N` sockets and omits the empty third. Both imports reach the node allowlist and fail with `reference_only` on `LoadImage`. |
