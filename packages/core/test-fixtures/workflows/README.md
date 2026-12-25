# ComfyUI workflow fixtures

The [fixture loader](../workflows.ts) finds every `<name>.expect.json` in this
directory and reads its three companions. Missing files or invalid
expectations fail the load.

| Suffix | Contents |
|---|---|
| `.ui.json` | Standard UI export (Menu > File > Export), except the hand-converted version 1 root |
| `.api.json` | API export from the same graph |
| `.object_info.json` | Server metadata for the graph's node classes, excluding frontend-only nodes and subgraph instances |
| `.expect.json` | API-to-UI execution ID map (`node` or `<instance>:<inner>`), omitted nodes, and expected outcomes for both formats. Refusals include a `code` and `stage` (`convert` or `gate`). |

## Source

Exported from stock ComfyUI `0df1646a9cd71d4c990a87014fb37797a2956ead` with no
custom nodes and `comfyui-frontend-package` 1.57.6. ComfyUI's `POST /prompt`
accepted every API fixture without node errors; Ephemera applies its own
allowlist during import. Prompts and model names are generic placeholders, and
each KSampler uses `randomize` for `control_after_generate`.

## Export hygiene

Only JSON indentation changed after export. Keep fixtures free of absolute
paths, usernames, hostnames, and client or machine IDs. Standard workflow
UUIDs, canvas metadata (`ds`, `frontendVersion`), and native reroute data
(`extra.reroutes`, `extra.linkExtensions`) are expected.

`sdxl-basic-v1.ui.json` was hand-converted from `sdxl-basic.ui.json` because
frontend 1.57.6 exports root graphs as version 0.4. Its nodes and paired API
graph (`sdxl-basic-v1.api.json`) match `sdxl-basic`, while its root follows
the version 1 subgraph schema (camelCase counters in `state` and object links).

The two image-input fixtures (`qwen-edit-images` and `qwen21-dynamic`) refer
to `fixture.png`, a 16 by 16 image on the source server that is not committed
here.

## Fixtures

- `sdxl-basic` covers a checkpoint, two text encoders, empty latent, KSampler,
  VAE decode, a SaveImage, and a PreviewImage (version 0.4 with tuple links).
- `sdxl-basic-v1` is the same graph in root version 1 format with object links.
- `flux-guidance` covers a UNET, dual CLIP and VAE loaders, FluxGuidance on
  positive conditioning, and ConditioningZeroOut on negative.
- `subgraph-promoted` puts both encoders and the sampler inside a subgraph
  instance (node 9, UUID type) with promoted text, seed, and steps running as
  `9:2`, `9:3`, and `9:5` (version 1 subgraph inside a version 0.4 root).
- `bypass-mute` tests a bypassed LoraLoader (mode 4) whose links pass through
  to the checkpoint and a muted text encoder (mode 2) dropped during conversion.
- `reroute-primitive` tests a legacy Reroute on the model link, a PrimitiveNode
  supplying 24 steps, and a native reroute in `extra.reroutes`.
- `hires-two-samplers` chains two KSamplers with LatentUpscaleBy (1.5x)
  between them and 0.5 denoise on the second pass.
- `qwen-text` runs TextEncodeQwenImageEdit with no image input and an empty
  latent and imports without errors.
- `qwen-edit-images` wires LoadImage into TextEncodeQwenImageEdit and is
  refused with `reference_only` in both formats.
- `qwen21-dynamic` converts two connected `images.image_N` inputs on
  TextEncodeQwenImage21, drops the empty third, and reaches the allowlist to
  fail with `reference_only` on LoadImage.
