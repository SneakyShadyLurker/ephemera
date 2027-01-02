# Starting measurements for generated faces

The generator has 50 starting references. Twenty characters can use the
same reference and still have different noses, eyes and jawlines.
A character with a Latvian background, a broad jaw and close-set eyes
keeps the jaw and eye spacing from the card. The generator can use the
Latvian survey for the remaining measurements. A second character with
the same description draws a different face from a different seed.

The [reader](../packages/core/src/figure/references.ts) uses only the
subject's own `ethnicity` field. A name, a place in the story, skin colour
and a photograph cannot select a reference. A missing or unrecognised
background leaves the original head generator alone.

## What the measurements mean

Each [reference](../packages/core/src/figure/face-references.ts) contains
female and male sample means or pooled estimates in millimetres. A blank
measurement in the source becomes a gap in the fit. In particular,
eye spacing and eye width describe different distances. Neither measures
eyelid folds. Mouth width tells us nothing about lip fullness.

| Distance | Landmarks | What changes |
| --- | --- | --- |
| Face width | zy–zy | Breadth across the cheekbones |
| Face length | n–gn | Root of the nose to the lower chin |
| Jaw width | go–go | Breadth between the angles of the jaw |
| Eye spacing | en–en | Distance between the inner eye corners |
| Nose width | al–al | Breadth across the outer wings of the nose |
| Nose height | n–sn | Root of the nose to its junction with the upper lip |
| Mouth width | ch–ch | Distance between the lip corners at rest |
| Eye width | en–ex | Inner to outer corner of one eye, averaged across sides when available |
| Nose projection | sn–prn | Distance from the base to the tip of the nose |

These are soft-tissue landmarks. See the [3D facial norms measurement
notes](https://www.facebase.org/resources/human/facial_norms/notes/).
The model approximates each site on a moving surface. Its head size,
landmark placement and range of shapes differ from the survey populations.

## Coverage and limits

The [international survey](https://pubmed.ncbi.nlm.nih.gov/16077306/)
measured 1,470 adults aged 18 to 30. Most sites contributed 30 women and
30 men. The tables below give the sources for the rows in the reader.
A regional row may rest on a single local sample. The examples describe
those samples, with female and male means in that order. They do not
predict an individual's face.

### Europe, the Nordics and the Baltics

| Reference | Basis and examples |
| --- | --- |
| European | Median for each distance across the 12 European samples below. The face width medians are 131.1 and 137.9 mm. |
| Western European | German sample, international tables 6a–b. Face widths were 123.4 and 133.2 mm. The same row covers British, Irish, French and other western labels. |
| Eastern European | Medians of the Bulgarian, Czech, Croatian, Hungarian, Polish, Russian, Slovak and Slovenian samples. Each also has a separate row from international tables 3, 4, 5, 8, 10, 12, 13 and 14, respectively. The regional jaw widths are 98.7 and 106.5 mm. |
| Southern European | Medians of the Greek, Italian and Portuguese samples. Each also has a separate row from international tables 7, 9 and 11. Regional face lengths were 116.4 and 124.5 mm, nose heights 52.8 and 56.2 mm. |
| Spanish | [3D study, tables 6 and 8](https://eurjanat.com/download/4224/?tmstv=1758897243#page=9), 320 women and 215 men. Seven distances rounded to 0.1 mm, averaging the two eyes. The authors excluded the cheek and jaw landmarks after checking their precision. |
| Nordic | The [four-region 3D nose study, table 1](https://journals.plos.org/plosgenetics/article?id=10.1371/journal.pgen.1006616#pgen.1006616.t001) supplies a Northern European proxy for nose width, height and projection. Tip distances were 16.4 and 17.6 mm. For men only, the [North Atlantic survey, table 1](https://ojs.setur.fo/index.php/frit/article/download/508/572#page=3) supplies median face width and length across historical Faroese, Icelandic and Norwegian samples. |
| Baltic | [Latvian tables 3 and 4](https://mokslozurnalai.lmaleidykla.lt/publ/1392-0138/2005/1/ActM_047_053.pdf#page=4), 21 women and 26 men, converted from centimetres. Face length was 118.8 and 124.8 mm. Estonian and Lithuanian labels share this small sample. |

Maltese cards use the Southern European row. The same row serves as a
proxy for a Mediterranean description with no closer match. A qualifier
such as `Mediterranean, Italian` uses the Italian reference once.
A more specific label such as Moroccan selects its own region.

The Greek and Southern European rows omit face breadth. In tables 7, 9 and 11,
the Greek, Italian and Portuguese male means ranged from 125.1 to
143.2 mm. The three sites disagreed on which sex had the broader face.
The [Granada study, tables 1 and 2](https://link.springer.com/article/10.1186/s12903-019-0898-y#Tab1)
measured a selected group with normal dental occlusion. Its middle face
width runs between the ears. Substituting it for cheekbone breadth
would mix landmarks. The wider European median still uses the original
12 sites, with each site counting once.

The Croatian row and the Eastern European and European eye width medians
omit the reported female eye width from that site. Two reported openings of
38.3 mm plus 29.7 mm between them would span 106.3 mm. The reported
outer span was 86.3 mm. The Spanish tip distances of 21.0 and 21.8 mm
sit well above the centre from the four-region nose study. Differences
in method could account for some of this gap. Both values reach the
limit on a single survey adjustment.

A [3D comparison of 744 Europeans](https://pmc.ncbi.nlm.nih.gov/articles/PMC9988837/)
found substantial overlap. The first four genetic principal components
explained 1.6% of facial variation in that cohort. Its northern group
included both Nordic and Baltic participants. It provides no basis for
treating the two regions as distinct types.

### Americas

| Reference | Basis and examples |
| --- | --- |
| North American | US worker data in the [Chilean comparison, tables 2–4](https://repository.tudelft.nl/file/File_688be4f6-0b8d-41c7-b37a-6421e198aca7?preview=1#page=9). Face width, jaw width, nose breadth and lip length only. The vertical dimensions start at the sellion, a different landmark. |
| African American | International tables 26a–b. Inner eye spacing was 34.4 and 35.8 mm. This sample applies to the combined description. A label like `Japanese American` selects the Japanese sample once. Listing `Japanese, American` separately blends the Japanese and North American samples. |
| Central American | [Michoacán, tables 4 and 5](https://tesisdigitales.umich.mx/server/api/core/bitstreams/ce6292ed-1f89-4899-821a-e8557e752c9e/content#page=40), 172 young adults. Six distances, including nose height of 48.9 and 51.9 mm. The reported face breadth falls below jaw breadth in both samples, so both widths are omitted. |
| Caribbean | [Afro-Caribbean sample, table 3.3](https://discovery.ucl.ac.uk/id/eprint/10116705/1/Evaluation_of_facial_soft_tiss.pdf#page=113), 16 of each sex. Only inner eye spacing and mouth width. For `Cuban`, [24 men in Yaguajay](https://revistas.unlp.edu.ar/raab/article/view/16496) supply face width and length. Neither sample is applied to an unspecified Caribbean background. |
| Chilean | The Chilean comparison above measured 229 women and 245 men. Jaw widths were 103.3 and 109.9 mm. The same four distances apply as in the US sample. |
| Mapuche | [50 adult men in coastal Chile, tables I and II](https://www.scielo.cl/scielo.php?pid=S0717-95022006000500012&script=sci_arttext). Face width 143.5, face length 123.1 and jaw width 108.2 mm. No generic Indigenous reference is inferred. |
| Colombian | [135 adults in Cali, tables 5 and 6](https://pmc.ncbi.nlm.nih.gov/articles/PMC7440945/). Six transverse distances, including eye widths of 29.8 and 32.0 mm. |
| Peruvian and Brazilian | [3D comparison, table 1](https://bds.ict.unesp.br/index.php/cob/article/download/1453/1170/8867). Separate rows for 19 Peruvian and 21 Brazilian volunteers. Tip distances were 14.8 and 17.2 mm in the first sample, 15.0 and 18.5 mm in the second. The study found similar facial proportions. |

South American labels without a closer match pool the Chilean, Colombian,
Peruvian and Brazilian rows. The Latin American pool adds Michoacán. The
reader uses this pool as a proxy for an unspecified Hispanic background.

### Asia

| Reference | Basis and examples |
| --- | --- |
| West Asian | Medians for the Azerbaijani, Iranian and Turkish samples in the international survey. The separate rows use tables 2, 15 and 16. The reported Iranian eye widths fit the outer spans poorly. Both the Iranian row and the regional eye width median omit them. The other two sites give regional eye widths of 31.8 and 32.5 mm. Regional nose heights were 55.2 and 58.1 mm. |
| Central Asian | [Uzbek sample, table 1](https://www.anthropol.ac.cn/CN/article/downloadArticleFile.do?attachType=PDF&id=1194#page=3) of 194 adults in China. Jaw widths were 109.2 and 116.6 mm. The outer eye span cannot replace a single eye's width. |
| South Asian | Indian sample, international tables 18a–b, with nose width, height and projection from the four-region 3D study. This combination leaves an individual card free to specify the bridge, tip and nostrils separately. |
| East Asian | Separate Singaporean Chinese and Japanese samples in international tables 19 and 22. For Korea, use the four transverse distances from the Chilean comparison. All three share the East Asian tip distance from the four-region study. |
| Southeast Asian | Separate Thai and Vietnamese samples, international tables 20 and 21. For example, mouth widths were 45.4 and 50.3 mm in the Thai sample and 48.5 and 47.5 mm in the Vietnamese sample. |

The broad East and Southeast Asian references average their respective rows.
Taiwanese cards use the East Asian pool. Kurdish and Yemeni cards use the
West Asian reference. The Asian pool averages the eight underlying rows.

### Africa

| Reference | Basis and examples |
| --- | --- |
| North African | Egyptian sample, international tables 17a–b. Inner eye spacing was 30.9 and 31.8 mm. |
| West African | [Nigerian 3D study, supplemental table 2](https://discovery.dundee.ac.uk/ws/files/76389159/Facial_Anthropometry_Measurements_Using_3D_Stereophotogrammetry_Analysis_Among_Nigerians.pdf#page=6), ages 25–49. Nose widths were 40.4 and 43.8 mm. Omit total height from the hairline and the unusually broad jaw measurements. Tip distance comes from the four-region study. |
| Central African | Angolan sample, international tables 23a–b. Eye widths were 27.1 and 28.5 mm. |
| East African | [72 Kenyan adults, tables 2 and 3](https://link.springer.com/article/10.1186/s40902-019-0191-7). Eye widths were 33.7 and 34.0 mm. The row also covers inner eye spacing, nose height and width, and mouth width. |
| Southern African | Zulu sample, international tables 25a–b. Mouth widths were 52.2 and 56.2 mm. |

The African pool combines the five rows above. As elsewhere, site, age,
measurement method and sampling can all influence the apparent differences.
[Direct measurements and 3D scans can disagree](https://pubmed.ncbi.nlm.nih.gov/31053285/)
even when researchers use the same landmark names.

## From a reference to a face

1. **Centre each distance.** For the first eight distances, take the
   sex-specific median within each of four sets in the international
   survey. These are the 12 European samples, the three West Asian
   samples, the four East and Southeast Asian samples, and the Angolan
   and Zulu samples. Average the four medians. For tip projection,
   average the four groups in the 3D nose study. Round to 0.1 mm.
   Exclude the inconsistent Croatian female and Iranian eye widths
   from the regional medians and the calibration alike. The four
   female medians are 32.7, 31.8, 29.05 and 30.25 mm. Their mean rounds
   to 31.0 mm. The corresponding male medians of 34.3, 32.5, 29.6 and
   31.5 mm give a centre of 32.0 mm.
2. **Scale and blend.** Subtract the corresponding centre and divide by a
   rounded within-sample spread. For example, the scale is 6 mm for face
   breadth and 3 mm for eye spacing. These scales approximate the spreads
   in the international, Uzbek and nose studies. They are fitting choices.
   Interpolate the female and male differences using the figure's body
   setting. Skip an axis if a required measurement is missing. Clamp each
   result to ±2.5. Distinct matched rows share the weight equally. If the
   head reader recognises an additional origin without a survey, its
   share stays neutral. A Haitian and French background gets half the
   Western European offset. A Haitian, Dominican and French background
   gets one third. The two unsurveyed origins retain their own head
   contributions. Separate origins can also share one head
   group. Both `Tibetan and Japanese` and `Tibetan-Japanese` get half
   the Japanese offset. Separate names in the same region count too.
   `Ukrainian-Russian` combines the Eastern European proxy and the
   Russian sample in equal shares. A broad label for the same background,
   as in `Asian (Japanese)`, `White, Italian` or `Black, Nigerian`,
   adds no extra share. This also applies where regions overlap.
   `Middle Eastern (Egyptian)` uses the North African row alone.
   A distance drops out if no row supplies it.
3. **Vary the individual.** Each reference has a stable key. It selects
   the direction of rotation for each pair of the model's 64 random
   coordinates. A single reference turns each pair by 45 degrees.
   Mixed references average their signed angles. This preserves the
   length and distribution of the draw. A second draw for each local
   detail blends with the character's own variation. Brows, lids and lip
   contours can differ even when two measurements are close. A stated
   value always replaces the random detail. These are artistic choices.
   The survey does not assign a particular eyelid or lip shape to a
   background. The female Cuban and Mapuche examples, for instance,
   have individual variation but no survey distances.
4. **Account for the existing head.** The [fitter](../apps/web/src/figure/body/face.ts)
   measures the model's four group shapes relative to their equal mix at
   the same body setting. For each distance, it subtracts only the
   contribution of the groups with measurements. For example, the female
   Nordic sample lacks face width. On a Swedish and Japanese card, only
   the Japanese half of the head contributes to this correction.
   The fitter converts each survey difference to the model's units using
   the spread of that distance in millimetres. It requests 85% of the
   remaining change, up to 3.25 model standard deviations at full coverage
   or half that for a half-covered axis. A regularised solve over the
   170 Head directions (100 projected directions on older profiles)
   applies the changes together. Correlated features
   can move with them. No survey value sets an absolute mesh size.
5. **Keep the character.** Explicit traits, including a stated zero,
   remove the corresponding survey target before the editor applies any
   locks. A stated nose length covers height and projection. Locking a
   displayed value preserves the shape. Manual shifts remain relative to
   the generated face. A zero shift keeps that face. If a newer local
   reader recognises a feature that already has a saved shift, the shift
   stays relative. An absolute edit also keeps its meaning if the reader
   stops treating a description of a mark as a measurement of its
   location. When a fresh card analysis supplies a measured value,
   the locked slider sets an absolute value. Resetting the lock reveals
   the card measurement. A [portrait fit](FIGURE.md#local-portrait-fitting)
   skips the survey adjustment entirely. During a match, shape locks
   shift the portrait. Removing it restores the generated face, including
   the relative or absolute settings of any edits the user retained.

## Limits on shape changes

The editor stores each control in the range from −2.5 to +2.5. For
generated heads with a reference, the card and the survey use the same
landmarks where possible. A stated nose length affects height and
projection together. A stated trait can gain up to twice its usual
effect. Beyond two model units the response eases towards 3.6. A
relative slider distributes the available change over its full travel.

Large adjustments can reinforce one another. The viewer limits the
root mean square of the 60 shape controls to one slider unit. This
leaves room for several strong features. It also applies to edits on a
matched portrait, counting only the chosen offsets. The stored portrait
and slider values stay intact.

The viewer limits the starting head before applying relative edits.
For a generated face with a reference, the combined length of the 100
model coefficients cannot exceed 12 at this stage. On each of the nine
axes their combined effect cannot exceed 4.5 model spreads or 2.5
survey spreads, whichever is smaller.

When you widen the jaw, a wide nose specified on the card should
stay wide. The viewer solves the slider changes separately, holding
stated measurements in place. It reduces travel near an outer target
of seven model spreads or three survey spreads, whichever is smaller.
The combined length of the changes cannot exceed five model units.
Each final coefficient stays between −2.8 and +2.8. Local sculpting
then limits displacement to less than 5 mm per vertex. A final check
corrects near-folds in the resting surface. These are rendering limits,
independent of the range of real human faces.

## Saved profiles

The encrypted profile separates the offsets in `faceReference` from
`face` and the user's locks. Where only some sources have measured a
distance, `faceCoverage` records their shares. If a local name needs a
different mix of the four existing model groups, `faceGroups` supplies
it to the generated head. `faceVariation` stores the reference keys as
numeric masks with a common weight. For example, Angolan and Central African cards
start with the same head model. Explicit group shares from the extraction
take priority.
The aliases leave the portrait, colours, hair and body defaults alone.
Older fits rebuild from the saved cast and extraction, retaining the
seed, portrait and edits. The calculation needs no model call, external
lookup or per-frame work.
