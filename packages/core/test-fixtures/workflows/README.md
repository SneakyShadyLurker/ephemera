# ComfyUI workflow fixtures

[The fixture loader](../workflows.ts) discovers each `<name>.expect.json`
and reads its three companion files. Missing files and invalid expectations
fail the load.

| Suffix | Contents |
|---|---|
| `.ui.json` | Menu > File > Export, except the hand-converted version 1 root |
| `.api.json` | Export (API) from the same graph |
| `.object_info.json` | Server metadata for the graph’s classes, excluding frontend-only nodes and subgraph instances |
| `.expect.json` | API to UI execution IDs (`node` or `<instance>:<inner>`), omitted nodes and each format’s outcome. Refusals include a code and stage (`convert` or `gate`). |

## Source

Stock ComfyUI `0df1646a9cd71d4c990a87014fb37797a2956ead`, no custom nodes,
`comfyui-frontend-package` 1.57.6. Its `POST /prompt` accepted every API
fixture without node errors. Ephemera applies its own allowlist on import.
Model names and prompts are generic. Each KSampler uses `randomize` for
`control_after_generate`.

## Edits to the exports

Only JSON indentation changed on export. Keep exports free of absolute
paths, account and machine names, and client or machine IDs. Generated
workflow UUIDs, canvas metadata (`ds`, `frontendVersion`) and native
reroute data (`extra.reroutes`, `extra.linkExtensions`) are expected.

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
