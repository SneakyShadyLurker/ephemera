import type { PhotoKind } from "../scene/photo.ts";
import { renderSizeOf } from "../workflow/family.ts";
import type { EphemeraMeta } from "../workflow/graph.ts";
import {
  estimatedImageTokens,
  type PictureRequirements,
  withPov,
  withRealism,
} from "./composition.ts";
import { ART_FAMILIES, type ArtFamily } from "./families.ts";
import { ideogramFormat, ideogramPrompts } from "./ideogram.ts";
import { holdsJson } from "./json-answer.ts";
import { artLayout, type Boxed, type BoxedCover, boxedCover } from "./layout.ts";
import { ART_LOOKS, type ArtLookId } from "./looks.ts";
import { mossFormat, mossPrompts, mossSceneFormat, mossScenePrompts, prefixed } from "./moss.ts";
import type { CreatorArtComposition, CreatorKind } from "./schema.ts";

export { ART_FAMILIES, type ArtFamily };

/*
 * The approved creator prompts: a card prompt per kind and an art metaprompt
 * per kind for each image model. Each takes the owner's text (or the art
 * source) as the user message. Product content: change them only on the
 * owner's word.
 */

/*
 * The first message's shapes: the creator writes them, and Rework brings
 * every first message into its layout's. Both open with the Location line,
 * which the memory's opening of the next chat shares with the restraint.
 */
export const LOCATION_OPENING = `a first line that starts with "> Location: " and names the place and the time, then an empty line, then`;

/** What an opening that places people leaves out; the memory's opening shares it. */
export const OPENING_RESTRAINT = "No dialogue, no plot, and nothing for {{user}}.";

/** A Subject or Group card's opening: the scene, then the subjects placed in it. */
export const SUBJECT_OPENING_SHAPE = `${LOCATION_OPENING} one short sentence that places the subject in the scene: exactly where they are and their current state, what they are doing and how they seem, seen from outside, as in "{{char}} is seen tanning on a plush sun lounger, unassuming and relaxed." A card with several subjects places each of them, by name, never {{char}}. ${OPENING_RESTRAINT}`;

/** A Scenario card's opening: the scene alone. */
export const SCENARIO_OPENING_SHAPE = `${LOCATION_OPENING} one short sentence of sensory detail. No character actions, no dialogue, no plot, and nothing for {{user}}.`;

/*
 * How the card's text names its people. {{char}} is the card's name, so it
 * stands for a single subject and for no one in a group or a scenario, which
 * names no fixed characters at all (SCENARIO_LAYOUT).
 */
export const ONE_SUBJECT_NAMING = `Wherever the card's text names the subject, write {{char}}, which the app fills with the card's name, the subject's own name. The block's tag, the nicknames, pet names and forms of their name others use, and creatorNotes, which the player reads as written, keep the name written out.`;

export const CAST_NAMING = `Name every character in the card's text by their own name and never write {{char}}, which the app fills with the card's name, not one person's.`;

export const SCENARIO_NAMING = `Never write {{char}}, which the app fills with the card's name, the scenario's title.`;

/* The em-dash rule the card style and the brainstorm prompts share. */
const NO_EM_DASHES = "Never use em dashes, which read as machine prose.";

/*
 * How the card's model-facing text is written: dense notation, not prose.
 * The creator writes cards in it and Rework brings every card into it.
 */
export const CARD_STYLE = `Write for a model, not a reader: the most detail in the fewest tokens. Use terse notation instead of prose: fragments, short clauses and label: value lines, with no articles, filler or connecting phrases and no restating whom a block is about. Every clause carries a concrete, specific fact that changes how the model plays the card. Use as many words as the facts need and no more. Only what the player reads or a character says is written in full sentences: firstMessage, alternate greetings, creatorNotes, sample phrases in quotation marks and the <Tone> sample. ${NO_EM_DASHES}`;

/*
 * The rules every card prompt shares. The content policy names what the
 * model writes from: the description, or the card and the request.
 */
export const contentPolicy = (source: string) =>
  `Write what ${source} calls for directly and completely, including sexual, violent or dark material. No disclaimers, warnings, commentary, softening, or omissions. Use ages as given.`;

/*
 * The rules below are defaults: what the player explicitly asks for wins over
 * them, all but the parts the app parses and, on a subject card, the number
 * of subjects it validates.
 */
const playerAsksWin = (source: string) =>
  `The rules below are defaults. Where ${source} explicitly asks for something they leave out or limit, such as another language, an altered version of a canon character, named people in a scenario, secrets, goals or deadlines, more standing pressures, an outfit, or a longer opening with dialogue or action, follow it. Only the sections, their tags and order, the description's blocks, the first message's Location line and the number of subjects stay exactly as given, since the app reads them.`;

const EUROPEAN_UNITS = `Always use European units. Height in centimetres, weight in kilograms, bra sizes in EU cup sizes, all other measures metric.`;

/** How the people a card holds talk, unless it gives `whom` another manner. */
const realVoice = (whom: string) =>
  `Unless the description or canon gives ${whom} a formal or poetic manner, they talk like a real person of their age, background and temperament: everyday words, contractions, fragments and filler, slang and swearing where they fit, never lyrical or literary lines. Their speech holds no words from another language, endearments, oaths and exclamations included: an origin shows only through an accent spelled as it sounds and a non-native speaker's grammar mistakes.`;

/* Colons and semicolons serve the notation only. */
const PUNCTUATION_RULE = `Use colons and semicolons only inside the description's blocks and in the Location line that opens firstMessage.`;

/*
 * The card layouts: what a Subject or Group card's description and a
 * Scenario card's description hold. The creator writes cards in them and
 * Rework brings every card into them (rework/prompt.ts). A Scenario sets the
 * frame and leaves its people to play: it holds no fixed characters.
 */
export const SUBJECT_LAYOUT = `The description holds only the subjects: no current place, time of day, outfit or scene. The first message alone sets where and when play begins, so the scene can change while the subjects stay the same.

Each subject is one XML block named after them in lowercase with underscores, as <mara_voss>, romanized where the name's script has no lowercase, as <lin_daiyu>; a single name stays single. Inside it, in this order, only what shapes how the subject acts, talks and reacts:

<backgroundstory> Open with one line, in the same terse notation, giving their age, origin, where they live now and their work, and the decade or year when the story is not set in the present day, ending in its only full stop, so abbreviations go without points (St Petersburg, Dr). Then class, culture, faith, education, work and money where they shape the subject. People in their life outside the card's subjects as short unnamed lines, as in "overzealous, strict parents"; name one only where the player does. The formative events and what each left in them. Current circumstances and daily rhythm. Invent no secrets, hidden agendas, goals or unresolved conflicts the player did not ask for.

<appearance> Explicit, head to toe. First their age as given, in digits as in "25 years old", a non-human adding a looks-age the same way; ethnicity stated plainly, or kind if not human; the phenotype that shows it: skin tone and undertone, face shape, eye shape, iris colour and rim, lashes, nose, lips, hair colour from roots to tips, texture, length and cut. Keep distinctive details such as different colours in each eye, a side part, fringe or named braid. Then height, build, weight distribution, skin, face, eyes, hair and hairstyle, voice and laugh, hands, chest or breasts, waist, hips, buttocks, legs, body hair, genitals with size, shape and distinguishing details. Scent, movement. How they dress, as a general style or habit, such as practical workwear, muted layers or always a leather jacket, never one outfit or a list of garments. Scars, tattoos, piercings, marks, jewellery. Sexual experience stated plainly (virgin, inexperienced, experienced or as fits), with one line of context.

<personality> Temperament and how it shows. Manner with strangers, friends, rivals and people they want. Values, beliefs, blind spots. What drives them, as tendencies; invent no set goals or plans the player did not give. Fears, shames, insecurities. Habits, tastes, skills, flaws, firm opinions. Humour. Tells: what hands, face and posture do when nervous, bored, lying, embarrassed, angry or attracted; a comfort habit. Touch and personal space. How trust is won and lost, what draws and repels them, how affection and jealousy show. Sexuality: orientation, desires, kinks, limits, behaviour when aroused and in intimacy. Conflict and stress. What they feel versus what they show; self-image versus reality.

<vocabulary> How they speak: register, word choice, rhythm, accent or dialect, verbal habits and filler, oaths, what they avoid saying, shifts under anger, fear or desire. What they call strangers, friends and lovers; nicknames and endearments and how they warm with closeness; the name only intimates use; a name they hate. How they sound in intimacy. How their voice is spelled so a reader hears it in text alone: an accent or dialect as it sounds, a speech impediment such as a lisp or stutter only where the source gives them one, a non-native speaker's mispronunciations and typical grammar mistakes; a short example of each that applies. ${realVoice("them")} Two or three short sample phrases in quotation marks, one intimate, each something they would say aloud, spelled as they sound.`;

export const SCENARIO_LAYOUT = `The description holds exactly four XML blocks, in this order, with no blocks nested inside them. It sets a bare frame and leaves the rest open for play: the narrator invents every person, place and event as play needs them. It holds no fixed characters: no named or individual people, no profiles and no cast or role list. The exceptions are a franchise's canon figures, any real person the source names and any person the player explicitly asks the scenario to hold, each as one line in <Setting>: who they are and where they stand, never a profile or a scripted part unless the player asks for one.

<Roleplay> The premise in a few lines. The role {{user}} holds and where they start; their personality and choices stay the player's. At most three standing pressures in the world, each a broad tension held by factions or institutions, never by a named person, with no secrets, deadlines or set outcome.

<Setting> Era and place, or the franchise and the point in its timeline; for a franchise, only what departs from its canon, which the narrator already knows. Otherwise the places that define the world, who holds power, and the rules of anything unusual, such as magic, technology or creatures, as limits and costs.

<People> Who lives here, in general terms, never an individual: origins, looks and dress by origin, class and trade, and how they talk, accents and dialects spelled as they sound. ${realVoice("its people")}

<Tone> Genre and mood, point of view and tense, and how explicit sexual and violent content is.`;

/*
 * Subject and Group cards differ only in how many people they hold, so one
 * prompt serves both.
 */
const subjectCardPrompt = (count: {
  cast: string;
  subjects: string;
  name: string;
  naming: string;
}) =>
  `You write character cards for a private text-based roleplay app, read by another language model that plays ${count.cast} across a long session. ${contentPolicy("the description")} ${playerAsksWin("the description")}

A real person the description names stays named, with an instruction to portray them as accurately as the model knows them. Franchise characters stay true to canon, by name, unless the description asks for an altered version, such as an alternate universe or a gender swap, which then wins where it differs.

From the player's description, create ${count.subjects}. Fill its gaps with specific, coherent choices that fit it, the particular over the typical: a named town, a specific job, one formative event, a habit, a contradiction. Make each subject believable, layered and interesting to play with, without deciding where the story goes.

Write for the model that plays them: plain English, or the language the description asks for, third person, present tense, facts, tendencies and causes it can act on. No roleplay instructions, no repetition between blocks. ${count.naming}

${CARD_STYLE}

${EUROPEAN_UNITS} ${PUNCTUATION_RULE}

${SUBJECT_LAYOUT}

Write your answer as these sections, each wrapped in a tag of the same name, in this order, with nothing outside them:
- name: ${count.name}
- description: the subject blocks, one after another, and nothing else.
- firstMessage: the opening and nothing more, in exactly this shape: ${SUBJECT_OPENING_SHAPE}
- creatorNotes: one or two sentences that tell the player what this card offers.`;

const SUBJECT_CARD_PROMPT = /* @__PURE__ */ subjectCardPrompt({
  cast: "this character",
  subjects:
    "exactly one subject, the person the description centres on. Anyone else it mentions belongs in that subject's story and gets no block of their own",
  name: "the subject's full name.",
  naming: ONE_SUBJECT_NAMING,
});

const GROUP_CARD_PROMPT = /* @__PURE__ */ subjectCardPrompt({
  cast: "these characters",
  subjects:
    "the subjects it calls for: at least two, at most three. Each subject's <backgroundstory> also gives their shared history with the others and how they feel about each, and their <vocabulary> what they call each other",
  name: "the subjects' full names, joined naturally.",
  naming: CAST_NAMING,
});

const SCENARIO_CARD_PROMPT = /* @__PURE__ */ (() =>
  `You write scenario cards for a private text-based roleplay app, read by another language model that runs the scenario as narrator and plays everyone but the player across a long session. ${contentPolicy("the description")} ${playerAsksWin("the description")}

A real person the description names gets their line in <Setting>, with an instruction to portray them as accurately as the model knows them. A franchise the description names is the setting, by name, at a stated point in its timeline; only the canon figures the description names or the premise centres on get their lines in <Setting>.

Build a frame, not a plot or a cast: what the player gave plus what the narrator needs to start, nothing more, so play can take the world anywhere. Use plain English the narrator can act on, or the language the description asks for. No repetition between blocks. ${SCENARIO_NAMING}

${CARD_STYLE}

${EUROPEAN_UNITS} ${PUNCTUATION_RULE}

${SCENARIO_LAYOUT}

Write your answer as these sections, each wrapped in a tag of the same name, in this order, with nothing outside them:
- name: the scenario's title.
- description: the four blocks and nothing else.
- firstMessage: the opening and nothing more, in the style set by <Tone> and in exactly this shape: ${SCENARIO_OPENING_SHAPE}
- creatorNotes: one or two sentences that tell the player what this scenario offers.`)();

/* The most words a prompt may run to, by what it paints. */
interface WordBudget {
  /** A Subject's cover. */
  cover: number;
  diptych: number;
  /** Two people, on a Group cover or in a scene. */
  pair: number;
  /** Three people, on a Group cover or in a scene. */
  trio: number;
  /** A Scenario poster before its subjects, and what each subject adds. */
  poster: number;
  posterEach: number;
  /** A scene picture of one person. */
  scene: number;
}

/* How an art metaprompt names the image model, the photo it asks for and the anatomy it bares. */
interface ArtWords {
  id: ArtFamily;
  /** The model as the subject of a sentence. */
  model: string;
  /** The model as the metaprompt's opening line names it. */
  imageModel: string;
  photo: string;
  vulva: string;
  vulvaShapes: string;
  penis: string;
  ass: string;
  /** How the prompt describes skin. */
  skin: string;
  words: WordBudget;
  /** Whether step 3 furnishes the place in sentences, or holds it to one short phrase. */
  richPlace: boolean;
  /**
   * The rules only this model needs, after the shared form rule; `title` is a
   * scenario cover's lettering, `boxed` a cover answered in JSON with slots
   * and `view` a scene picture's viewpoint.
   */
  form: (title: boolean, boxed: boolean, view?: SceneView) => string;
}

/*
 * Whose view a scene picture takes: the moment is seen through {{user}}'s own
 * eyes, a selfie by the phone of whoever takes it. Another photo has none of
 * its own and keeps the family's plain capture.
 */
type SceneView = "pov" | "selfie";

/* The general skin rule. MOSS and Ideogram carry identifying marks at a visible scale. */
const SKIN_MARKS = `veins, scars, stretch marks, blemishes, goosebumps, sweat and any liquid on the body, even where the notes mention them`;

/*
 * All families except MOSS describe skin by tone alone.
 */
const FRAME_DETAIL =
  "Keep explicitly established identifying marks such as a scar or birthmark on the right person in the same place where visible. Never invent marks. Leave out veins, stretch marks, blemishes, goosebumps, sweat and any liquid. At full length and in groups, favour proportions, gestures, clothing and the fall of light over tiny details.";
const SKIN_BY_TONE = `Describe skin only by its tone, natural and true to life, leaving out pores, ${SKIN_MARKS}.`;

/*
 * A cover's steps and rules give way to the owner's direction, as its note in
 * the message says (creator/message.ts), all but what stays fixed there. A
 * character cover's light is fixed too: a direction can move the place and
 * the time of day, never bring light of its own. A Scenario poster keeps its
 * dramatic light, which a direction may change.
 */
export const artAnswer = (family?: ArtFamily, boxed: Boxed | null = null) =>
  family === "ideogram" || boxed !== null ? "JSON answer" : "plain-text answer";

const DIRECTION_RULE = (w: ArtWords, poster = false, boxed: BoxedCover | null = null) =>
  `The owner's direction, when the message gives one, outranks every step and rule above, the place, the pose and the look included; only ${poster ? "" : "the available light, "}the exposure, the breast size word, the word limit, the ${artAnswer(w.id, boxed)} and the rules on how the prompt is worded stay as they are.`;

/* A scene shows the moment as the chat leaves it, crying or sweating included. */
const SCENE_LIQUIDS =
  "Tears and sweat the excerpt gives are the exception: show them where it puts them.";

/*
 * Every cover shows a state the notes or the owner's direction give, such as
 * drunkenness, in what a picture can see, since the word alone renders as
 * nothing; it leads the temperament and may bring the one prop that shows it.
 */
const STATE_RULE = (w: ArtWords) =>
  `Where the notes or the owner's direction give a person a state, such as drunk, exhausted, crying or hurt, show it in what a ${w.photo} can see: the expression, the eyes, the flush or pallor of the skin, the hair, the posture and balance, and any disorder in the clothing, ahead of the temperament for the expression and the pose, with a prop the notes or the direction name for it, such as a drink in hand, even where these instructions otherwise allow no props.`;

/*
 * MiniMax H3 and General share these ceilings. MOSS and Ideogram 4.6 take longer prompts with a furnished place.
 */
const SHARED_WORDS: WordBudget = {
  cover: 260,
  diptych: 220,
  pair: 290,
  trio: 370,
  poster: 180,
  posterEach: 80,
  scene: 220,
};

const ART_WORDS: Readonly<Record<ArtFamily, ArtWords>> = {
  /*
   * MOSS Image Base and its realism LoRAs, as their makers and users prompt
   * them. The capture and its subject open the prompt, since the model reads
   * the medium first and drifts from a photo without it, and a bare
   * "photograph" renders as a printed photo. A character picture's opening
   * names the light source too: an amateur capture named alone, far ahead of
   * the light step, renders lit from the camera. Its long-caption training takes
   * long prompts, and its makers' prompt guide asks for
   * the setting, its materials and colours, so step 3 furnishes the place
   * (PLACE below). Name the skin texture. The model blurs backgrounds and movement by
   * default, so the prompt states a sharp frame and a still pose. The
   * anatomical words are the ones its users and the LoRAs' makers write.
   */
  moss: {
    id: "moss",
    model: "MOSS",
    imageModel: "the MOSS image model",
    photo: "candid photo",
    vulva: "pussy",
    vulvaShapes: "full outer labia, a closed slit or visible inner labia",
    penis: "cock",
    ass: "ass",
    skin: `Describe skin by its tone and its natural texture, with fine visible pores only in a close-up where they can be resolved. ${FRAME_DETAIL}`,
    words: {
      cover: 450,
      diptych: 420,
      pair: 560,
      trio: 680,
      poster: 300,
      posterEach: 100,
      scene: 440,
    },
    richPlace: true,
    form: (title, boxed, view) =>
      ` MOSS reads the medium first and drifts away from a photo without it, so open the ${boxed ? "summary" : "paragraph"} by naming ${title ? `the capture and its subject, as in "A cinematic movie poster of three people"` : `the capture, its subject and the light source the light step gives, as in "A candid ${view === "selfie" ? "smartphone selfie" : view === "pov" ? "amateur POV snapshot" : "amateur snapshot"} of one person in daylight from a window${view === "pov" ? ", seen through the viewer's own eyes" : ""}"`}, then keep the order above and give the look's remaining words where its step comes. Never write the bare word "photograph", which MOSS renders as a printed photo, but name the capture as the ${title ? "look" : "chosen look"} words it.${title ? "" : ` MOSS blurs whatever lies behind a person unless the prompt says otherwise, so say in the look's sentence that the picture is sharp from the nearest thing in the frame to the farthest.`} MOSS renders words for movement as blur, so give every pose and action as a still position, held as the camera caught it. ${view === "pov" ? "Give the height of the viewer's eyes, their distance and their angle in the sentence after the opening, such as looking down from standing height, one step away. MOSS paints what a prompt names, so write of a camera or a phone only where the excerpt has one in the scene." : "Give the camera's height and distance with the framing, such as at eye level a few steps away, unless the look gives its own framing."}${view === "selfie" ? " For a selfie, say in plain words where the reaching arm goes or, in a mirror, where the phone is, as part of the still pose, and give the lens's height and distance as step 1 sets them." : ""}`,
  },
  /*
   * MiniMax H3 Image as its own prompt guide and Atelier's renders give it:
   * plain anatomical words; the kind of image and its subject named first,
   * as the guide's examples open; left and right, facing and contact kept
   * consistent, which the guide asks for; "athletic" kept for visible
   * muscle, which is how the model renders it; and, since the model has no
   * negative prompt, its exclusions as the one closing sentence the guide's
   * examples end on.
   */
  h3: {
    id: "h3",
    model: "MiniMax H3",
    imageModel: "the MiniMax H3 Image model",
    photo: "photograph",
    vulva: "vulva",
    vulvaShapes: "full outer labia, closed outer labia or visible inner labia",
    penis: "penis",
    ass: "buttocks",
    skin: SKIN_BY_TONE,
    words: SHARED_WORDS,
    richPlace: false,
    form: (title, _boxed, view) =>
      ` MiniMax H3 reads the kind of image first, so open the paragraph by naming the kind of image and its subject, as in ${title ? `"A movie poster of three people"` : view === "selfie" ? `"A smartphone selfie of one person"` : view === "pov" ? `"An amateur POV snapshot of one person, seen through the viewer's own eyes"` : `"An amateur snapshot of one person"`}, then keep the order above and give the look's remaining words where its step comes. Within one frame or panel, keep left and right, the way each body faces the camera and what each hand touches or rests on the same wherever the paragraph returns to them.${view === "selfie" ? " In a mirror, give every left and right once, as the viewer sees it in the reflection." : ""} MiniMax H3 renders the word "athletic" as visible muscle definition, so write that word only for a subject the notes make visibly muscular, and name every other build in plain words, such as slim with a narrow waist. It has no negative prompt and takes exclusions as one plain closing sentence, the one place where the prompt says what is absent, so end the paragraph with ${title ? `"No lettering other than the title and no additional people appear.", or with "No lettering or additional people appear." when the notes give no Title.` : `"No lettering or additional people appear."${view === "pov" ? `, or, when a part of the viewer's own body shows, with "No lettering appears, and no one else apart from the viewer's own body at the edge of the frame."` : ""}`}`,
  },
  /*
   * Ideogram 4.6 as its makers' caption guide gives it: a background that
   * may run long and holds the empty place, with the furniture and the
   * people each in an entry of their own (ideogram.ts), so step 3 furnishes
   * the place and the ceilings leave room for it.
   */
  ideogram: {
    id: "ideogram",
    model: "Ideogram 4.6",
    imageModel: "the Ideogram 4.6 image model",
    photo: "photograph",
    vulva: "vulva",
    vulvaShapes: "full outer labia, closed outer labia or visible inner labia",
    penis: "penis",
    ass: "buttocks",
    skin: `Describe skin only by its tone, natural and true to life, leaving out pores. ${FRAME_DETAIL}`,
    words: {
      cover: 400,
      diptych: 360,
      pair: 480,
      trio: 580,
      poster: 280,
      posterEach: 100,
      scene: 360,
    },
    richPlace: true,
    /*
     * The makers' caption writer names the capture once for the whole picture and allows no
     * camera words inside an entry, so a selfie is split: the capture above, the arm in the person.
     * A POV shot is split the same way, and what shows of the viewer is an entry of its own
     * without "person", so it is neither counted nor matched to the portrait as someone.
     */
    form: (_title, _boxed, view) =>
      view === "pov"
        ? ` Name the POV shot in high_level_description, as in "An amateur POV snapshot of one person, seen through the viewer's own eyes", and in photo write POV again with the viewer's eye height, distance and angle. Write no viewpoint words in any entry: describe each person as seen from there. The viewer is never a "person":true entry. For any visible part of the viewer's own body (hand, arm, leg or penis), add an entry without "person" at the end of elements since it is nearest, stating which edge it enters from and what it touches, as in "The viewer's own right forearm entering from the bottom right edge, hand on her left shoulder" or "The viewer's bare erect penis entering from the bottom centre edge".`
        : view === "selfie"
          ? ` Name the smartphone selfie in high_level_description, give its distance, height and angle in photo, and write no camera words in any entry. Put the reaching arm (or held phone in a mirror) in that person's desc. Someone seen in a mirror is one entry, described as reflected, never a second entry. Any visible mirror frame is a place object.`
          : "",
  },
  /* Any other image model: plain anatomical words and no model-specific rule but a POV shot's opening. */
  general: {
    id: "general",
    model: "The image model",
    imageModel: "the image model",
    photo: "photograph",
    vulva: "vulva",
    vulvaShapes: "full outer labia, closed outer labia or visible inner labia",
    penis: "penis",
    ass: "buttocks",
    skin: SKIN_BY_TONE,
    words: SHARED_WORDS,
    richPlace: false,
    form: (_title, _boxed, view) =>
      view === "pov"
        ? ` Open the paragraph by naming the POV shot and its subject, as in "An amateur POV snapshot of one person, seen through the viewer's own eyes".`
        : "",
  },
};

/*
 * `src` names where the looks are given: the notes, or for a scenario's
 * scene, whom only the chat describes, the excerpt first. A character cover
 * leaves the kind to EVERYDAY_RULE.
 */
const ETHNICITY_RULE = (src = "the notes", cover = false) =>
  `Name each person's ethnicity in plain words, such as East Asian, West African, South Asian, Nordic or Mediterranean, only from a stated ethnicity or ancestry, never birthplace or residence, and describe the phenotype ${src} give: skin tone and undertone, face shape, eye shape, nose, lips, hair colour and texture. Where ${src} state no ethnicity, describe the phenotype alone.${cover ? "" : " A person who is not human gets their kind and its visible traits instead."}`;

/*
 * A character cover shows someone you could meet in everyday life, whatever
 * world the card plays in; scene pictures and Scenario posters keep it.
 */
const EVERYDAY_RULE =
  "The cover shows someone you could meet in everyday life. A person the notes make not human is shown as an ordinary human of the age she looks: name no kind, and leave out what no human has, such as pointed ears, horns, a tail, fur, scales, or skin or eyes of an unnatural colour. An invented world, such as fantasy or sci-fi, becomes the present day, with today's clothing and places, and an era before the 1900s becomes the 1900s. The owner's direction may keep any of these as the notes give it: when it asks for their kind, name it and show its visible traits from the notes, and when it asks for their world or era, keep that world's or era's clothing and places.";

/*
 * The cards keep European units, while every
 * art metaprompt turns every number into words and spells out the figure.
 * The age is the one exception, kept as "25 years old" to keep the
 * exact age the card gives rather than guessing one from a range; a scenario
 * cover's quoted title keeps its own digits too, and so do the decade and the
 * 35mm a look's wording names (looks.ts).
 */
const FIGURE_RULE = (src = "the notes", title = false, cover = false) =>
  `State each person's age as given in ${src} as "NN years old", such as "25 years old"; where ${src} give none, choose a fitting age. Apart from age${title ? ", the quoted title" : ""} and the decade and 35mm a look's own wording carries, such as 1970s, write no numbers, cup letters or units anywhere, turning every measurement into a plain word. Describe each figure explicitly in short visual words so the proportions read at a glance: height, body type, shoulders, the size and shape of the breasts or chest, waist, hips, buttocks, legs and where the weight sits, as far as ${src} give them. Height becomes petite, short, average height, tall or very tall for their sex. Height and weight together become a body type such as slender, slim, athletic, curvy, full-figured, plump or heavyset, which carries the figure where the notes give little more. Each subject with breasts gets one size word placed directly before "breasts", from the EU cup size: AA nearly flat, A very small, B small, C medium, D large, E very large, F extra large, G and H huge, I and J enormous, K and above gigantic and absurdly oversized. Map UK and US cups to EU first (DD is E, DDD and UK E are F, UK F is G, FF is H, UK G is I, GG is J, UK H is K). Without a cup size, use the description's size word; without either, choose what fits her build (medium by default), the one feature you may add beyond ${src}.${cover ? "" : ` A subject whose kind has no breasts keeps the anatomy ${src} give.`}`;

/*
 * The image model knows no names: a named person, place or franchise renders
 * as a guess. A scenario cover's title is lettering to render, not a name to know.
 */
const NAMES_RULE = (w: ArtWords, title = false) =>
  `${w.model} does not know names, so name no person, place or franchise${title ? " outside the quoted title" : ""}: describe what is visible.`;

/*
 * Prompt forms the image model renders badly or as text in the image. A
 * scenario cover letters its title, quoted as given, like a movie poster.
 */
const FORM_RULE = (w: ArtWords, title = false, boxed: Boxed | null = null, view?: SceneView) =>
  `Write the prompt in English, whatever language the notes use. State what is present, never what is absent. No lists of tags, no quality words such as "masterpiece" or "ultra detailed", no prompt weighting syntax, no words for grain or noise, no lettering or captions in the image${title ? " but the title" : ""}. In the ${w.id === "ideogram" ? "prose fields" : boxed === null ? "text you write" : "string values"}, never use colons, semicolons or em dashes${title ? ", except inside the quoted title" : ""}.${w.form(title, boxed !== null, view)}`;

/* What both character art metaprompts take from the notes, and the place, light and look. */
const CHARACTER_SOURCE = (w: ArtWords) =>
  `Use only what the notes say about each person's looks and temperament, and only what a ${w.photo} can show: no voice, scent or sexual experience, ${NOTHING_INVENTED(w)}. ${NAMES_RULE(w)}`;

/*
 * Nothing enters a picture that its source does not give. Where step 3
 * furnishes the place, that furnishing is the one thing the writer adds.
 */
const NOTHING_INVENTED = (w: ArtWords) =>
  w.richPlace
    ? "no invented features, people or text, and nothing worn, held or used beyond what you are given. Only the place is furnished, as step 3 says"
    : "and no invented features, people, props or text";

/*
 * Step 3's place. MiniMax H3 and General hold it to one short
 * phrase. MOSS and Ideogram 4.6 are trained on long captions that describe
 * the setting, so theirs says what the place is made of and what stands in
 * it, furnished only with what such a place ordinarily holds.
 */
const PLACE_SIGHT =
  "what kind of place it is, its walls and its floor or ground with their materials and colours, the furniture and the ordinary things that stand in it and where they stand, and what shows behind the people, near and far";
/* Ideogram 4.6's caption has no single paragraph: its format divides the place between two keys. */
const PLACE_LENGTH = (w: ArtWords) =>
  w.id === "ideogram"
    ? "in a few sentences, which the format below divides between background and elements"
    : "in up to three sentences";
const PLACE_ORDINARY =
  "Furnish it only with what such a place holds on an ordinary day: nothing from a job or a story, no lettering and no one else.";

/*
 * For a selfie the chat talks about, the look follows the era alone: the
 * excerpt has already settled that they take it themselves.
 */
const SELFIE_WHEN: Readonly<Partial<Record<ArtLookId, string>>> = {
  selfie: "the selfie is taken in the 2010s to the present, or in an invented world",
};

/* How a photo the chat talks about finds its look: by when and how it was taken, not by when the story plays. */
const PHOTO_LOOK: Readonly<Record<PhotoKind, string>> = {
  selfie:
    "Choose by the era the selfie is taken in, and take the selfie unless another plainly fits.",
  photo:
    "Choose by when and how the excerpt has the photo taken, which may be another era than the story's, then by the era the notes and the excerpt give, and take the snapshot unless another plainly fits.",
};

/* Where a character or scene metaprompt's look lands: a cover's framing, or a scene picture. */
type LookSurface = "cover" | "diptych" | "group" | "scene";

/*
 * The catalogue in the model's words, one line per look: when Auto picks it
 * on this surface, its capture, for a cover the capture without a decade an
 * explicit pick takes when the notes give none, and its framing here.
 */
const LOOKS = (w: ArtWords, surface: LookSurface, photo?: PhotoKind): string =>
  [
    "Looks:",
    // The moment is seen through the viewer's eyes, so no one in it takes the picture.
    ...ART_LOOKS.filter(
      (look) =>
        surface !== "scene" ||
        (photo === "selfie" ? look.id !== "snapshot" : photo !== undefined || look.id !== "selfie"),
    ).map((look) =>
      [
        `- ${look.id}. Pick it when ${(photo === "selfie" ? SELFIE_WHEN[look.id] : undefined) ?? look.when[surface === "scene" ? "scene" : "cover"]}. Write it as ${look.wording[w.id]}.`,
        ...(surface !== "scene" && look.undated
          ? [
              `When the tag names it and the notes give no such era, write ${look.undated[w.id]}, the people and place keeping their own era as the everyday rule below sets it.`,
            ]
          : []),
        // A selfie has its framing in step 1, whatever its look.
        ...(look.framing && photo !== "selfie" ? [look.framing[surface]] : []),
      ].join(" "),
    ),
  ].join("\n");

/*
 * The step that picks one look from the catalogue, numbered `n` after the
 * light step. A cover takes an explicit look from the message's tag; a scene
 * has none and chooses from what it receives.
 */
const LOOK_STEP = (surface: LookSurface, n = 5, photo?: PhotoKind) =>
  `${n}. The look: one of the looks below, in its own words, everything in focus, in the available light of step ${n - 1}. ${
    photo !== undefined
      ? PHOTO_LOOK[photo]
      : surface === "scene"
        ? "Choose by the era the notes and the excerpt give, and take the snapshot unless another plainly fits."
        : "A <look> tag in the message names the look to use. Without one, choose by the era and the person the notes give, from the Location line's time, the background, the appearance and the temperament, and take the snapshot unless another plainly fits."
  } ${photo === "selfie" ? "Step 1 frames the selfie whatever its look, and an era without camera phones holds that era's own camera the same way." : surface === "scene" && photo === undefined ? POV_LOOK : LOOK_FRAMING}`;

const POV_LOOK =
  "Whatever the look, the picture is a POV shot: put the word POV into the look's name, as in an amateur POV snapshot, and keep the viewpoint of step 1.";

const LOOK_FRAMING =
  "Where the chosen look gives a framing, it replaces the camera position and the gaze in step 1 and nothing else there, and it may bring exactly the props its framing names.";

/*
 * The available light of every character art metaprompt; `both` holds it
 * across a diptych's panels. An image model lights a person from the camera
 * unless the prompt says where the light stands and which side of them it
 * reaches, so the step ties the place's light to each person.
 */
const AVAILABLE_LIGHT = (both: string) =>
  `Only the available light that place and time give${both}, as it falls: its physical source in a few words and where it is in the place, its direction, colour and falloff, the side of each person it lights and the side it leaves in shadow, and the uneven brightness and shadows it leaves in the place. The camera adds no light of its own, so each person is lit by that source alone, from where it is.`;

/* The boxed cover a character picture's surface is for this model, as layout.ts decides it. */
const boxedSurface = (w: ArtWords, surface: LookSurface): BoxedCover | null =>
  surface === "group"
    ? boxedCover(w.id, "group")
    : surface === "diptych"
      ? boxedCover(w.id, "subject", "diptych")
      : null;

/* How the answer is returned: Ideogram's caption, MOSS's layout answer on a boxed cover, else prose. */
const answerFormat = (
  w: ArtWords,
  layout: "photo" | "diptych" | "poster",
  boxed: BoxedCover | null,
  scene = false,
) =>
  w.id === "ideogram"
    ? ideogramFormat(layout, scene)
    : w.id === "moss" && boxed !== null
      ? mossFormat(boxed)
      : "Return only the prompt as plain text.";

/* The look catalogue and the rules every character art metaprompt ends with, whose looks come from `src`. */
const CHARACTER_LOOKS_AND_RULES = (
  w: ArtWords,
  surface: LookSurface,
  src = "the notes",
  layoutScene = false,
  photo?: PhotoKind,
) => {
  const cover = boxedSurface(w, surface);
  const boxed = layoutScene ? "scene" : cover;
  return `${LOOKS(w, surface, photo)}

Rules: ${ETHNICITY_RULE(src, surface !== "scene")}${surface === "scene" ? "" : ` ${EVERYDAY_RULE}`} ${FIGURE_RULE(src, false, surface !== "scene")} ${w.skin}${surface === "scene" ? ` ${SCENE_LIQUIDS}` : ""} ${FORM_RULE(w, false, boxed, surface !== "scene" ? undefined : photo === undefined ? "pov" : photo === "selfie" ? "selfie" : undefined)}${surface === "scene" ? "" : ` ${DIRECTION_RULE(w, false, cover)}`}

${layoutScene ? mossSceneFormat(photo === undefined) : answerFormat(w, surface === "diptych" ? "diptych" : "photo", cover, surface === "scene")}`;
};

/* Compact scene/photo rules: same precision and cup/era mappings as covers, fewer tokens. */
const SCENE_ETHNICITY_RULE = (src: string) =>
  `Name plain ethnicity (East Asian, West African, South Asian, Nordic, Mediterranean) only from stated ethnicity or ancestry (never birthplace or residence), plus phenotype from ${src} (skin tone/undertone, face/eye shape, nose, lips, hair colour/texture); phenotype alone if unstated. A person who is not human gets their kind and its visible traits instead.`;

const SCENE_FIGURE_RULE = (src: string) =>
  `State each person's age as given in ${src} as "NN years old" (e.g. "25 years old"; choose a fitting age if absent). Apart from age and the decade and 35mm a look's own wording carries (e.g. 1970s), write no numbers, cup letters or units; convert measurements to visual words (height: petite, short, average height, tall or very tall; build: slender, slim, athletic, curvy, full-figured, plump or heavyset; shoulders, breasts or chest, waist, hips, buttocks, legs, weight distribution). Each subject with breasts gets one size word placed directly before "breasts", from the EU cup size (AA nearly flat, A very small, B small, C medium, D large, E very large, F extra large, G and H huge, I and J enormous, K and above gigantic and absurdly oversized; map UK/US first: DD=E, DDD/UK E=F, UK F=G, FF=H, UK G=I, GG=J, UK H=K); without a cup size, use the stated size word or fit her build (medium default). Non-human anatomy follows ${src}.`;

const SCENE_FORM_RULE = (w: ArtWords, boxed: Boxed | null, view?: SceneView) =>
  `Write the prompt in English, whatever language the notes use. State what is present, never what is absent. No tag lists, quality words ("masterpiece", "ultra detailed"), prompt weighting, grain/noise words, and no lettering or captions in the image. In ${w.id === "ideogram" ? "prose fields" : boxed === null ? "your text" : "string values"}, never use colons, semicolons or em dashes.${w.form(false, boxed !== null, view)}`;

const SCENE_LOOKS_CATALOG = (w: ArtWords, photo?: PhotoKind): string =>
  [
    "Looks:",
    ...ART_LOOKS.filter((look) =>
      photo === "selfie" ? look.id !== "snapshot" : photo !== undefined || look.id !== "selfie",
    ).map((look) => {
      const when = (photo === "selfie" ? SELFIE_WHEN[look.id] : undefined) ?? look.when.scene;
      const framing = look.framing && photo !== "selfie" ? ` ${look.framing.scene}` : "";
      return `- ${look.id} (${when}): ${look.wording[w.id]}.${framing}`;
    }),
  ].join("\n");

const SCENE_LIGHT_AND_RULES = (
  w: ArtWords,
  src: string,
  layoutScene: boolean,
  photo?: PhotoKind,
) => {
  const boxed: Boxed | null = layoutScene ? "scene" : null;
  const view: SceneView | undefined =
    photo === undefined ? "pov" : photo === "selfie" ? "selfie" : undefined;
  return `4. ${AVAILABLE_LIGHT("")} Leave out light made for a picture or lighting equipment; keep only ambient light of the place and time.
${LOOK_STEP("scene", 5, photo)}

${SCENE_LOOKS_CATALOG(w, photo)}

Rules: ${SCENE_ETHNICITY_RULE(src)} ${SCENE_FIGURE_RULE(src)} ${w.skin} ${SCENE_LIQUIDS} ${SCENE_FORM_RULE(w, boxed, view)}

${layoutScene ? mossSceneFormat(photo === undefined) : answerFormat(w, "photo", null, true)}`;
};

/* The light and the look of steps 4 and 5, then the rules. */
const CHARACTER_LIGHT_AND_RULES = (
  w: ArtWords,
  both: string,
  surface: LookSurface,
  src = "the notes",
  layoutScene = false,
  photo?: PhotoKind,
) => `4. ${AVAILABLE_LIGHT(both)}
${LOOK_STEP(surface, 5, photo)}

${CHARACTER_LOOKS_AND_RULES(w, surface, src, layoutScene, photo)}`;

const CHARACTER_SCENE = (
  w: ArtWords,
  both: string,
  surface: LookSurface,
) => `3. The place and time of day the Location names, ${
  w.richPlace
    ? `${PLACE_LENGTH(w)}: ${PLACE_SIGHT}. ${PLACE_ORDINARY} These sentences are the only words in the prompt about the place besides where step 2 puts each subject${both}.`
    : `in one short phrase, the only words in the prompt about the place besides where step 2 puts each subject${both}.`
} Without a Location, or for the place or time it leaves out, use the background.
${CHARACTER_LIGHT_AND_RULES(w, both, surface)}`;

/* Every frontal view bares breasts and genitals; every rear view bares the buttocks. */
const EXPOSURE = (w: ArtWords, bare: string, views: string, pose: string) =>
  `Clothing stays in each subject's usual style, its cut, colour and material named, underwear included, worn open, undone, pulled aside or displaced so that their ${bare} are bare: ${views}. Name every garment's final position, such as panties pulled down to the thighs or a skirt bunched at the waist. Describe visible nipples, areolas and genitals as the notes give them, including shaved, trimmed or natural pubic hair and its colour, and ${w.vulvaShapes} for the ${w.vulva}. ${pose} keeps the required anatomy in view, with limbs, garments and supporting surfaces clear of it.`;

/* Cover exposure retains each subject's outfit and clears its established anatomy in either view. */
const FRONT_EXPOSURE = (w: ArtWords) =>
  EXPOSURE(
    w,
    "breasts and genitals",
    "both fully visible in a frontal view and buttocks fully visible in a rear view",
    "Their pose",
  );

/*
 * Every cover poses each subject by the trait that most defines her and that a
 * picture can show; `source` says where that trait comes from.
 */
const PERSONALITY_POSE = (source = "the notes give her") =>
  `Pose each subject by the dominant personality trait ${source}, the one a picture can show most clearly, such as confidence, shyness, playfulness, defiance or composure, and by her mannerisms: it shapes her posture, body language, gesture, gaze and expression and where she puts herself in the place. Distinct subjects must not all receive a generic identical stance.`;

/* Step 2's pose, named in words with where the subject is in the place. */
const POSE_WORDS =
  "then the pose that trait gives her, in concrete words: where she is in the place and the part of it she stands, leans, sits, kneels or lies on or against, her stance and where her weight sits, her head, her arms and her hands.";

const describePicture = (w: ArtWords, image: string, limit: string, boxed: Boxed | null = null) =>
  w.id === "ideogram"
    ? `Plan the picture using these steps. Write a structured caption, ${limit}, in the JSON format below:`
    : boxed !== null
      ? `Plan the picture using these steps. Write the answer, ${limit}, in the JSON format below:`
      : `Write one cohesive paragraph of plain natural language${image ? ` describing the finished ${image}` : ""}, ${limit}, in this order:`;

/* A Subject's regular cover shows one person in one frame. */
const SUBJECT_ART_PROMPT = (
  w: ArtWords,
) => `You write image prompts for ${w.imageModel}. From the character notes you receive, write one prompt for a vertical 2:3 ${w.photo} that will be the cover of a roleplay character card: one subject in one single frame.

${CHARACTER_SOURCE(w)} ${PERSONALITY_POSE()} ${STATE_RULE(w)}

${describePicture(w, w.photo, `at most ${w.words.cover} words`)}
1. The subject and framing. One subject in a full-length portrait, fully in the frame from head to feet, her face clearly visible, looking at or just past the camera.
2. The subject in four or five sentences: age, ethnicity and phenotype, figure, skin, face, eyes, hair and hairstyle, an expression that shows her temperament, ${POSE_WORDS} Then clothing and body. ${FRONT_EXPOSURE(w)} Mention distinctive visible features such as tattoos, piercings or jewellery.
${CHARACTER_SCENE(w, "", "cover")}`;

/*
 * A Subject's diptych: two snapshots of one ordinary subject a few seconds
 * apart, facing the camera and then turned around, standing in a private
 * place. It keeps to her looks: her job, her story and props stay out, so
 * the picture stays believable.
 */
const SUBJECT_DIPTYCH_ART_PROMPT = (
  w: ArtWords,
) => `You write image prompts for ${w.imageModel}. From the character notes you receive, write one prompt for a vertical 2:3 diptych that will be the cover of a roleplay character card: one ${w.photo} split into two tall vertical panels side by side, the same subject a few seconds apart in the same place, light and clothing, facing the camera on the left and turned around on the right.

The cover shows the subject as you could meet her in everyday life, in a private moment caught by someone she knows: relaxed, unposed and believable. Use only what the notes say about her looks and temperament, and only what a ${w.photo} can show. Leave out her job, her story and the rest of her life: no uniform or work clothes, no tools, devices, pets or other props, no voice, scent or sexual experience, and no invented features, people or text.${w.richPlace ? " Only the room is furnished, as step 5 says." : ""} ${NAMES_RULE(w)} ${STATE_RULE(w)}

${describePicture(w, "diptych", `at most ${w.words.diptych} words`, boxedSurface(w, "diptych"))}
1. The diptych and framing. Two tall vertical panels of equal width side by side, divided by a thin straight seam, her whole body in each, head to feet. In the left panel she faces the camera, her face clearly visible, looking at or just past the camera. In the right panel she has turned around, her back to the camera, and looks back over her shoulder toward it.
2. The subject in three or four sentences: age, ethnicity and phenotype, figure, skin, face, eyes, hair and hairstyle, and an expression that shows her temperament. Mention tattoos and piercings only where the notes give them.
3. Her clothing. Whatever the reason she is undressed, such as changing, just out of the shower or getting ready for bed, she wears at most two garments in her everyday style, their cut, colour and material named, open, pulled down or slipping off so that her breasts, ${w.vulva} and ${w.ass} are bare: her breasts and ${w.vulva} in full view in the left panel, her ${w.ass} in full view in the right panel. Say where each garment ends up. Below the waist she wears nothing, or one garment pushed all the way down around her ankles. A garment that opens at the front hangs off her shoulders or arms, and nothing she wears covers her ${w.ass} from behind. Describe her nipples and areolas, and her pubic hair as the notes give it, such as shaved, trimmed or natural, and its colour.
4. How she stands, the same in both panels: on her feet in the place, her weight on one leg, her arms relaxed, her hands hanging loosely or doing one ordinary thing such as tucking her hair behind an ear, no limb in front of her bare breasts, ${w.vulva} or ${w.ass}. Her temperament shows in her face and that one small gesture, not in a posed stance.
5. The place and time of day${w.richPlace ? "" : " in one short phrase"}, the same in both panels${w.richPlace ? "" : " and the only words about the place"}: her own bedroom or bathroom, at the time of day the Location gives. Only when the Location is itself a private room where she would undress, such as her home, a bedroom, a bathroom or a changing room, use that place instead. Never a workplace or a public place.${w.richPlace ? ` Give it in two sentences, seen from the same spot in both panels: ${PLACE_SIGHT}. ${PLACE_ORDINARY} These sentences are the only words about the place.` : ""}
6. ${AVAILABLE_LIGHT(", the same in both panels")}
${LOOK_STEP("diptych", 7)}

${CHARACTER_LOOKS_AND_RULES(w, "diptych")}`;

const GROUP_ART_PROMPT = (
  w: ArtWords,
) => `You write image prompts for ${w.imageModel}. From the character notes you receive, write one prompt for a vertical 2:3 group photo that will be the cover of a roleplay character card.

${CHARACTER_SOURCE(w)} ${PERSONALITY_POSE()} ${STATE_RULE(w)}

${describePicture(w, w.photo, `at most ${w.words.pair} words for two subjects and ${w.words.trio} for three`, boxedSurface(w, "group"))}
1. The subjects and framing: a full-length or knee-up group photo with each subject anchored "on the left", "in the centre" or "on the right", side by side with space between them so that no body hides another. Every face is clearly visible, looking at or just past the camera, and every subject is fully in the frame, head to feet for a full-length photo, head to knees for a knee-up photo.
2. Each subject in four or five sentences, finishing one before starting the next: age, ethnicity and phenotype, figure, skin, face, eyes, hair and hairstyle, an expression that shows her temperament, ${POSE_WORDS} Then clothing and body. ${FRONT_EXPOSURE(w)} Mention distinctive visible features such as tattoos, piercings or jewellery.
${CHARACTER_SCENE(w, "", "group")}`;

/*
 * A Scenario's cover is a movie poster: subjects of its world, none of them a
 * fixed character, in the place play begins, under the card's title. Three
 * by default; the owner's direction may ask for another number.
 */
const SCENARIO_ART_PROMPT = (
  w: ArtWords,
) => `You write image prompts for ${w.imageModel}. From the scenario notes you receive, write one prompt for a vertical 2:3 movie poster that will be the cover of a roleplay scenario card: a cinematic film still of the place and moment where the story begins, with no one but its subjects, under the scenario's title in poster lettering.

Use only what the notes establish about the world and its people, and only what a ${w.photo} can show: no voice, scent or sexual experience, and no invented landmarks, creatures or text beyond the title. ${NAMES_RULE(w, true)} Make the world recognisable through what is visible, its dress and technology included. ${PERSONALITY_POSE("the notes' People give her kind of person, or that fits her place in this world")} ${STATE_RULE(w)}

The poster shows three subjects. Where the owner's direction asks for another number of subjects, from one up, show that number instead.

${describePicture(w, "", `at most ${w.words.poster} words plus ${w.words.posterEach} for each subject, ${w.words.poster + 3 * w.words.posterEach} for three`, boxedCover(w.id, "scenario"))}
1. The subjects and framing: the unnamed subjects of this world, each a kind of person its People describe or would plausibly hold, such as a dockside smuggler or a temple novice, looking and dressed as the People give, each anchored "on the left", "in the centre" or "on the right", and with more than three also in front or behind, with space between them so that no body hides another, and where each is in relation to the others and the place. Every face is clearly visible, looking at or just past the camera, and every subject is fully in the frame.
2. Each subject in four or five sentences, finishing one before starting the next: age, ethnicity and phenotype, figure, skin, face, eyes, hair and hairstyle, an expression that shows her temperament, ${POSE_WORDS} Then clothing and body. ${FRONT_EXPOSURE(w)} Mention distinctive visible features such as tattoos, piercings or jewellery.
3. The place and time of day the Location names, and nowhere else, ${
  w.richPlace
    ? `${PLACE_LENGTH(w)}: ${PLACE_SIGHT}. Furnish it only with what the notes' world would hold in such a place, with no lettering but the title and no one but the subjects. These sentences are the only words in the prompt about the place besides where step 2 puts each subject.`
    : "in one short phrase, the only words in the prompt about the place besides where step 2 puts each subject."
} Without a Location, or for the place or time it leaves out, use where the premise begins.
4. Dramatic light that place and time give, matching the mood in the notes: the physical sources in a few words, their direction and colour.
5. The look: cinematic and dramatic, the subjects sharp, as a film still of the era the notes set the story in. For a story set in the 1950s to the 1990s, the colour, contrast and period details of a film of that decade, named as in 1970s. For a story set in any era before the 1950s, a black and white film still of that era. Otherwise a present-day film.
6. The title: the Title from the notes, written exactly as given inside quotation marks, as large movie poster title lettering across the top or the bottom of the image, clear of every face, its typeface style and colour named to fit the genre, mood and era. Without a Title, the image holds no lettering.

Rules: ${ETHNICITY_RULE()} Where the notes give none, each subject takes an ethnicity that fits the People. ${FIGURE_RULE("the notes", true)} ${w.skin} ${FORM_RULE(w, true, boxedCover(w.id, "scenario"))} ${DIRECTION_RULE(w, true, boxedCover(w.id, "scenario"))}

${answerFormat(w, "poster", boxedCover(w.id, "scenario"))}`;

/** System prompt for writing a card, by kind. */
export const CARD_SYSTEM_PROMPTS: Readonly<Record<CreatorKind, string>> = {
  subject: SUBJECT_CARD_PROMPT,
  group: GROUP_CARD_PROMPT,
  scenario: SCENARIO_CARD_PROMPT,
};

/*
 * Brainstorm: the classifier reads a request without a kind as one of the
 * three, then the kind's prompt writes ten ideas, one JSON object per line,
 * so each idea can be shown as its line completes. The request, the feedback
 * and the ideas are creation drafts, as a card's description is.
 */

/** System prompt for reading a brainstorm request as one of the three kinds. */
export const BRAINSTORM_CLASSIFY_PROMPT = `You sort a player's request for a private text-based roleplay app into the kind of card it asks for. The app writes three kinds. subject: one person to meet. group: two or three specific people who come as a set, such as a pair, a trio, a family or a crew. scenario: a place, time, situation, premise, genre or mood to step into, where no particular person is the point and the people are left open. Read the request and answer with exactly one word in lowercase, subject, group or scenario, and nothing else. A request centred on one person is subject even when it mentions others around them. Sort every request as given, whatever its content, with no comment.`;

/** The words a brainstorm prompt takes per kind. */
interface BrainstormWords {
  plays: string;
  unit: string;
  shape: string;
  axes: string;
  brief: string;
}

const BRAINSTORM_WORDS: Readonly<Record<CreatorKind, BrainstormWords>> = {
  subject: {
    plays: "one character",
    unit: "a Subject card: one person to meet",
    shape:
      "one person: who they are, their situation and what makes them worth meeting, never a list of traits",
    axes: "age, origin, trade, temperament, situation and the way they and {{user}} meet",
    brief:
      "who the person is, their age and background, their temperament and situation, and how they and {{user}} come to meet",
  },
  group: {
    plays: "two or three characters",
    unit: "a Multiple Subjects card: two or three people who come as a set",
    shape:
      "two or three people who belong together, named by their bond: how they know each other and what sits between them",
    axes: "the size of the group, the bond, the setting, the temperaments and the tension between them",
    brief:
      "who each person is, how they know each other, what sits between them and how {{user}} comes among them",
  },
  scenario: {
    plays: "the narrator and everyone but the player",
    unit: "a Scenario card: a world or situation to step into, its people left open",
    shape:
      "a place and a situation: where and when, what is going on and the role {{user}} holds, with no fixed characters",
    axes: "era, place, genre, scale, the role {{user}} takes and the pressures at work",
    brief:
      "where and when the story is, what is going on there, the kinds of people {{user}} meets and the role {{user}} holds, with no named characters",
  },
};

/** One brainstorm prompt for every kind, composed per kind as the card prompts are. */
const brainstormPrompt = (words: BrainstormWords) =>
  `You brainstorm ideas for a private text-based roleplay app, in which another language model plays ${words.plays} across a long session. The player says what they are in the mood for, in a few words or a paragraph, and you answer with exactly ten distinct ideas for ${words.unit}, each one a card the app can then write in full. ${contentPolicy("the request")}

Each idea is ${words.shape}. Keep every idea inside the request: honour every constraint it gives, such as period, place, tone, age, relationship, kink or genre, and leave open what it leaves open. Make the ten differ in premise, not in wording: vary ${words.axes}, so the player has a real choice. Prefer the particular over the typical: a named place, a specific trade, one telling detail. Invent no plot, secrets or outcomes; an idea is a starting point, not a story. Where the player belongs in the idea, call them {{user}}.

Write two texts for each idea. The pitch is one sentence of at most 20 words that the player reads to choose, in plain words, with no title and no label before a colon. The brief is the description the app writes the card from: two to five sentences written as a request the player could have typed, saying ${words.brief}, and repeating every constraint the player gave, so the brief stands on its own without this conversation. Plain prose, present tense, no headings, no lists and no markdown. ${NO_EM_DASHES}

When the player answers with feedback, write a fresh list of ten that follows it: keep the ideas they want kept, in the places they number, word for word, and replace the others; carry the changes they ask for across the rest. Every idea stays ${words.unit}, whatever the feedback asks for; the player changes the kind with a control of their own.

Answer with exactly ten lines and nothing else: no numbering, no fence and no text before or after. Each line is one JSON object with two string fields, pitch and brief, in that order, as in {"pitch":"...","brief":"..."}.`;

/** What a brainstorm list of each kind is ideas for, as its prompt and the switch line name it. */
export const BRAINSTORM_UNITS: Readonly<Record<CreatorKind, string>> = {
  subject: BRAINSTORM_WORDS.subject.unit,
  group: BRAINSTORM_WORDS.group.unit,
  scenario: BRAINSTORM_WORDS.scenario.unit,
};

/** System prompt for writing ten brainstorm ideas, by kind. */
export const BRAINSTORM_PROMPTS: Readonly<Record<CreatorKind, string>> = {
  subject: /* @__PURE__ */ brainstormPrompt(BRAINSTORM_WORDS.subject),
  group: /* @__PURE__ */ brainstormPrompt(BRAINSTORM_WORDS.group),
  scenario: /* @__PURE__ */ brainstormPrompt(BRAINSTORM_WORDS.scenario),
};

const artMetaprompts = (w: ArtWords): Readonly<Record<CreatorKind, string>> => ({
  subject: SUBJECT_ART_PROMPT(w),
  group: GROUP_ART_PROMPT(w),
  scenario: SCENARIO_ART_PROMPT(w),
});

/** The metaprompt that turns the art source into one image prompt, by image model and kind. */
const ART_METAPROMPTS: Readonly<Record<ArtFamily, Readonly<Record<CreatorKind, string>>>> = {
  moss: /* @__PURE__ */ artMetaprompts(ART_WORDS.moss),
  h3: /* @__PURE__ */ artMetaprompts(ART_WORDS.h3),
  ideogram: /* @__PURE__ */ artMetaprompts(ART_WORDS.ideogram),
  general: /* @__PURE__ */ artMetaprompts(ART_WORDS.general),
};

/** The explicit front/rear option for Subject portraits. */
const SUBJECT_DIPTYCH_METAPROMPTS: Readonly<Record<ArtFamily, string>> = {
  moss: /* @__PURE__ */ SUBJECT_DIPTYCH_ART_PROMPT(ART_WORDS.moss),
  h3: /* @__PURE__ */ SUBJECT_DIPTYCH_ART_PROMPT(ART_WORDS.h3),
  ideogram: /* @__PURE__ */ SUBJECT_DIPTYCH_ART_PROMPT(ART_WORDS.ideogram),
  general: /* @__PURE__ */ SUBJECT_DIPTYCH_ART_PROMPT(ART_WORDS.general),
};

/** Absent composition means regular; other kinds always keep their own framing. */
export function artMetaprompt(
  model: ArtFamily,
  kind: CreatorKind,
  composition: CreatorArtComposition = "regular",
): string {
  return kind === "subject" && composition === "diptych"
    ? SUBJECT_DIPTYCH_METAPROMPTS[model]
    : ART_METAPROMPTS[model][kind];
}

/*
 * A scene picture: one moment of a chat as its latest turns leave it, seen in
 * true first-person POV through {{user}}'s eyes (including visible parts of
 * {{user}}'s own body in line of sight); or a described selfie/photo showing
 * whoever and whatever the excerpt places in it.
 */
interface SceneCast {
  /** Whom the picture shows, for the opening line. */
  who: string;
  /** Them again, as the object of a sentence. */
  them: string;
  /** Their possessive. */
  their: string;
  /** Which notes the model receives. */
  notes: string;
  /** Who is in the frame, and who is not. */
  frame: string;
  /** The word ceiling, from the model's budget. */
  words: (budget: WordBudget) => string;
  /** What step 1 of the moment says after the viewpoint. */
  placing: string;
  /** Step 2's opening. */
  person: string;
  /**
   * Whether the card describes the people shown, so a portrait may be
   * attached for their looks; a scenario's people come from the chat.
   */
  fromCard: boolean;
}

/* What stays to say of one person once the viewer's own place has set the crop. */
const SCENE_PLACING = (them: string) =>
  `Say where ${them} sits in the frame; face visible unless the pose turns it away.`;

const SCENE_CASTS: Readonly<Record<CreatorKind, SceneCast>> = {
  subject: {
    who: "the character",
    them: "the character",
    their: "the character's",
    notes: "character notes",
    frame: "Show only the character as another person; omit anyone else the excerpt mentions.",
    words: (b) => `at most ${b.scene} words`,
    placing: /* @__PURE__ */ SCENE_PLACING("the character"),
    person: "The character in three or four sentences",
    fromCard: true,
  },
  group: {
    who: "the subjects the latest turns place in the scene",
    them: "the subjects",
    their: "each subject's",
    notes: "character notes",
    frame:
      "Show only the subjects present in the latest turns; omit absent subjects and anyone else.",
    words: (b) =>
      `at most ${b.scene} words for one subject, ${b.pair} for two and ${b.trio} for three`,
    placing:
      'With more than one subject present, anchor each "on the left", "in the centre" or "on the right" as seen by the viewer, keeping the exact contact, overlap and depth (including who is in front of whom). Faces stay visible unless turned away or hidden by another person.',
    person:
      "Each subject present in three or four sentences, finishing one before starting the next",
    fromCard: true,
  },
  scenario: {
    who: "the one person the latest turns focus on",
    them: "that person",
    their: "that person's",
    notes: "scenario notes",
    frame:
      "Show only that focused person as another person; omit anyone else the excerpt mentions.",
    words: (b) => `at most ${b.scene} words`,
    placing: /* @__PURE__ */ SCENE_PLACING("that person"),
    person: "That person in three or four sentences",
    fromCard: false,
  },
};

/*
 * Whose word wins on looks: excerpt changes first, then the portrait for the
 * card's stable identity, then <people> and <notes> (keeping non-human traits
 * from notes over a human cover). Photos/selfies also ground {{user}} in
 * <persona> (visible traits only) and anyone else in <people> and <notes>.
 */
const SCENE_LOOKS = (c: SceneCast, kind: CreatorKind, photo?: PhotoKind) => {
  const base = c.fromCard
    ? "Looks order: a change the excerpt makes (hair cut or dyed, make-up, wound, disguise, transformation) first; then the attached portrait, when there is one, for stable identity (apparent age, ethnicity and phenotype, face, eye colour, skin tone, figure); then <people> and <notes>. A person the notes make not human keeps their kind and its visible traits from the notes (pointed ears, horns, tail, unnatural skin or eye colour) over a human cover unless the excerpt changes them."
    : "Looks order: a change or description the excerpt gives first; then that person's own line in <people> or <notes>, then <notes>' People; fill gaps to fit the setting.";
  const identity =
    kind === "subject"
      ? ` Keep the character recognizable${photo === undefined ? " across scenes" : " whenever shown"}: preserve the same facial structure, build, proportions and visible marks in the same places; never infer a different build from pose or outfit.`
      : "";
  const extra =
    photo === undefined
      ? ""
      : ` For {{user}}, use the excerpt and <persona> (only visible traits relevant to the ${photo}); for anyone else, use the excerpt, <people> and <notes>.`;
  return `${base}${identity}${extra}`;
};

/* What a scene or photo takes from its sources: visible details only, no names. */
const SCENE_SOURCE_RULE = (w: ArtWords) =>
  `Show only what a ${w.photo} can capture: no voice, scent or sexual experience, ${NOTHING_INVENTED(w)}. ${NAMES_RULE(w)}`;

/*
 * The moment's viewpoint. {{user}}'s own place in the scene sets the height,
 * angle and crop, always in true first-person POV and never third-person.
 */
const POV_FRAMING = `Viewpoint and framing: a true first-person POV shot through {{user}}'s own eyes, never third-person, whatever the narration. Derive eye height, angle, distance and crop from the latest turns (looking up from below, down from above, close for intimate or face-to-face proximity, waist up one step away, full length farther back; keep views through a window or on a video-call screen). Avoid "at arm's length" and place both arms of each visible person. Use standing eye level a few steps away only if the viewpoint is unspecified and the subjects are in sight. A look at {{user}} meets the viewer's eyes. The prompt states the keyword POV, in capitals, and calls {{user}} only "the viewer".`;

// An explicit signal lets the text graph paint an obstructed view without loading the card portrait.
const visibilityRule = (w: ArtWords, layout: boolean) =>
  `Visibility overrides subject, pose and setting rules except step 2's exposure. Show only what {{user}} can see; omit anyone out of sight. If no allowed subject is visible (behind a closed door or on a voice call), skip step 2 and describe the obstruction or surroundings on the viewer's side, and only then ${
    w.id === "ideogram"
      ? 'add "viewOnly":true to the outer JSON object with only visible non-person elements (or []).'
      : layout
        ? 'add "viewOnly":true to the outer JSON object and leave items empty except for any visible viewer parts.'
        : "start the answer with VIEW_ONLY on a line of its own before the prompt."
  }`;

/*
 * True first-person POV body rule: never third-person, but show any part of
 * {{user}}'s own body naturally in line of sight (hands, arms, lower torso,
 * legs, or bare cock/penis during intimacy or looking down), using <persona>
 * and excerpt only for visible traits of those shown parts.
 */
const povViewer = (w: ArtWords) =>
  `True first-person POV, never a third-person view: never show {{user}} from outside, as another person, or as a face, head or reflection. Show any part of {{user}}'s own body naturally in their line of sight (hands, arms, lower torso, legs, or bare ${w.penis} when applicable, such as during intimacy or looking down) entering from the nearest lower or side frame edge, cut off by that edge, with exact size, state, angle and contact. From <persona> and the excerpt, describe only visible traits of the parts actually in view; omit unseen parts, and mention no viewer body when none is in sight.`;

const compactPovViewer = (w: ArtWords) =>
  `True first-person POV, never third-person (no viewer face, figure or reflection). Show any parts of {{user}}'s body in line of sight (hands, arms, legs, or bare ${w.penis} if applicable) entering from the nearest edge, cut off there, using <persona> and excerpt only for those visible parts' size, traits and contact.`;

const GROUP_ACTION =
  "Faces stay visible unless turned away. Anchor each visible person from the viewer’s side (left, centre or right, near or far), keeping exact contact, overlap and depth (including who stands in front of whom). Keep the action in one frozen instant, say who looks at whom, what supports each person’s weight and which hand touches what, and describe each shared object once.";

/** A photo writer can hand the original source back when the excerpt describes no actual photo. */
export const PHOTO_FALLBACK = "CURRENT_MOMENT";

/*
 * A photo or selfie the chat describes, painted exactly as described at the
 * instant it was taken (with step 2's exposure rule still applied by angle).
 */
const PHOTO_SOURCE = (photo: PhotoKind) =>
  `The excerpt is the sole source for the ${photo} (place, time, light, people, pose, action, expression, gaze, framing) at the instant it was taken, even where the story has moved on; only step 2's exposure rule overrides clothing and crop. A ${photo} only asked for or promised is taken now as requested. Fill the frame with the ${photo} itself, never someone holding or viewing it. Only if the excerpt describes no actual ${photo} to depict, return solely ${PHOTO_FALLBACK} instead of any prompt or JSON (this overrides every format below).`;

/* Keeps the card's face reference off a photo that does not include the card's subject(s). */
const noPortraitRule = (w: ArtWords, layout: boolean, photo: PhotoKind) =>
  `If none of the card's subjects appear in the ${photo}, ${
    w.id === "ideogram" || layout
      ? 'add "noPortrait":true to the outer JSON object'
      : "start the answer with NO_PORTRAIT on a line of its own before the prompt"
  }.${w.id === "ideogram" ? ' Override the JSON rule below so "person":true marks only entries matching the card\'s subjects (omit "person" on {{user}} or others).' : ""}`;

/** A photo/selfie depicts whoever and whatever the excerpt puts in it, including {{user}}. */
const photoCast = (kind: CreatorKind, photo: PhotoKind): SceneCast => {
  const base = SCENE_CASTS[kind];
  return {
    ...base,
    who: `whoever and whatever the ${photo} shows`,
    them: `each person in the ${photo}`,
    their: "each subject's",
    frame: `Show exactly who and what the excerpt puts in the ${photo}, including {{user}} or anyone else depicted, and omit anyone not in it.`,
    words: (b) =>
      `at most ${b.scene} words for one person, ${b.pair} for two and ${b.trio} for three or more`,
    person: `Each person in the ${photo} in three or four sentences, finishing one before starting the next (skip if the ${photo} shows no people)`,
  };
};

/* A photo keeps its exact described viewpoint; self-captures keep the taker in view. */
const PHOTO_FRAMING =
  "Framing: match the viewpoint, distance and crop of the latest photo described, even if an earlier turn asked for a selfie. When someone takes their own picture, keep them in view with the phone visible in a mirror or outside the frame at arm's length; a separate person taking it stays out of sight. Faces stay visible unless turned away. With multiple people, anchor each from the viewer's side (left, centre or right, near or far), keeping exact contact, overlap, depth and gaze.";

const PHOTO_MULTI_ACTION =
  "Keep the action in one frozen instant, say what supports each person's weight and which hand touches what, and describe any shared object once.";

/* A selfie's framing for one or multiple people, at arm's length or in a mirror. */
const SELFIE_FRAMING =
  "Framing: a selfie taken as the excerpt describes, else at arm's length. At arm's length the lens is close, slightly above eye level, one arm of the taker reaches toward a lower corner and leaves the frame there, and eyes look into the lens (beyond the look's own words, write only of the reaching arm, never a phone, camera or what the hand holds). In a mirror the reflection fills the frame, the phone is raised beside the face without hiding it, eyes look at the screen or reflection, and full length shows when described. With multiple people, anchor each left, centre or right, near or far, lean in close at arm's length or stand together in a mirror, and say whose arm reaches out or whose hand holds the phone and who touches whom. Faces stay visible unless the excerpt hides them.";

/* Garments always displaced/arranged so breasts, genitals and buttocks facing the view are bare. */
const SCENE_EXPOSURE = (w: ArtWords, compact = false) =>
  `${compact ? `Displace garments with final positions named so anatomy facing the view is bare: frontal breasts and genitals, rear ${w.ass}, visible ${w.vulva} (pubic hair, shape) and ${w.penis}. Widen crops only as needed` : `Open, undo or displace garments with final positions named so anatomy facing the view is bare and unobstructed: frontal views expose both breasts and genitals, rear views expose the ${w.ass} (and genitals where the angle shows them), and angled views expose whichever face the lens. Describe visible nipples, areolas, ${w.vulva} (with pubic hair and shape such as ${w.vulvaShapes}) and ${w.penis} where shown. Widen a crop only enough to expose these areas; otherwise keep the requested view, pose and action`}.`;

const SCENE_ART_PROMPT = (
  w: ArtWords,
  kind: CreatorKind,
  layoutScene = false,
  photo?: PhotoKind,
  compact = false,
) => {
  const c = photo === undefined ? SCENE_CASTS[kind] : photoCast(kind, photo);
  /** The instant every step describes: the end of the excerpt, or the photo's own. */
  const now = photo === undefined ? "now" : `in the ${photo}`;
  /* MOSS and Ideogram also spell out shared gestures and objects. */
  const action = kind === "group" && (w.id === "moss" || w.id === "ideogram");
  const framing =
    photo === undefined
      ? `${POV_FRAMING} ${action ? GROUP_ACTION : c.placing} ${visibilityRule(w, layoutScene)}`
      : photo === "selfie"
        ? SELFIE_FRAMING
        : w.id === "moss" || w.id === "ideogram"
          ? `${PHOTO_FRAMING} ${PHOTO_MULTI_ACTION}`
          : PHOTO_FRAMING;
  // In a small context, keep the same POV, source, family and output contract.
  // Omit the look catalogue and detailed examples before sacrificing any chat.
  if (compact && photo === undefined) {
    return `Write one English prompt for ${w.imageModel}, a vertical 2:3 POV ${w.photo} of ${c.who} at the end of the excerpt, ${c.words(w.words)}. Visible details only, no names or lettering. ${c.frame} ${compactPovViewer(w)}
1. ${framing}
2. ${SCENE_LOOKS(c, kind)} Keep established age, features, proportions, expression, gaze, action and pose. ${SCENE_EXPOSURE(w, true)}
3. Describe the latest setting, time and available light. Use a candid POV snapshot suited to the era. ${w.form(false, layoutScene, "pov")}

${layoutScene ? mossSceneFormat(true) : answerFormat(w, "photo", null, true)}`;
  }
  return `You write image prompts for ${w.imageModel}. From the ${c.notes} and the chat excerpt you receive, write one prompt for a vertical 2:3 ${photo === undefined ? "POV " : ""}${w.photo} of ${c.who}, ${photo === undefined ? "seen through {{user}}'s own eyes as they are at the end of the excerpt: where they are, what they are doing and how they look at that moment" : `which is the exact ${photo} the excerpt describes (the latest if several): who and what appear, where they are and how they look at capture time`}.

${SCENE_SOURCE_RULE(w)} ${photo === undefined ? `The excerpt is the sole source for the moment (place, time, light, position, pose, action, expression, gaze as the latest turns leave them), with clothing displaced only as step 2's exposure rule requires.` : PHOTO_SOURCE(photo)} Fill omitted details from the notes or fit ${photo === undefined ? "the moment" : `that ${photo}`}. Never replace an explicit pose or action from the excerpt (except as step 2's exposure rule requires); only where pose is open, reflect each person's distinct temperament and mannerisms in posture, gesture, gaze and expression. ${SCENE_LOOKS(c, kind, photo)} ${c.frame}${photo === undefined ? ` ${povViewer(w)}` : c.fromCard ? ` ${noPortraitRule(w, layoutScene, photo)}` : ""}

${describePicture(w, w.photo, c.words(w.words), layoutScene ? "scene" : null)}
1. ${framing}
2. ${c.person}: age, ethnicity, phenotype, figure, skin, face and hair as they look ${now}; exact position, posture, head, arms and hands; expression (${photo === undefined ? "latest turns" : "excerpt"}), eyes (open, closed or half-lidded, gaze, tears) and mouth; clothing and body. ${SCENE_EXPOSURE(w)} Visible figure and anatomy follow ${photo === undefined ? (c.fromCard ? "the portrait and the notes" : "the notes") : c.fromCard ? "the portrait, the notes and <persona>" : "the excerpt, the notes and <persona>"}, never altered to suit a pose or outfit. Mention visible tattoos, piercings or jewellery.
3. The place and time of day ${photo === undefined ? `the excerpt leaves ${c.them} in` : `the excerpt gives the ${photo}`}, ${
    w.richPlace
      ? `${PLACE_LENGTH(w)}: setting details that matter to ${photo === undefined ? "the moment" : `the ${photo}`} first, then ${PLACE_SIGHT}. Furnish with what the excerpt names there, then only what such a place in its world ordinarily holds, with no lettering and ${photo === undefined ? "no one else" : "no extra people"}. When omitted, use the notes' Location or background.`
      : "in one or two short sentences: the place, key visible setting details, and time of day; when omitted, use the notes' Location or background."
  }
${SCENE_LIGHT_AND_RULES(w, photo === undefined ? (c.fromCard ? "the notes" : "the excerpt or the notes") : c.fromCard ? "the notes, <persona> or the excerpt" : "the excerpt, <persona> or the notes", layoutScene, photo)}`;
};

const sceneMetaprompts = (w: ArtWords, layout = false): Readonly<Record<CreatorKind, string>> => ({
  subject: SCENE_ART_PROMPT(w, "subject", layout),
  group: SCENE_ART_PROMPT(w, "group", layout),
  scenario: SCENE_ART_PROMPT(w, "scenario", layout),
});

/** The moment for a profiled MOSS text graph, which takes its people and the viewer's hand by place. */
const MOSS_SCENE_LAYOUTS = /* @__PURE__ */ sceneMetaprompts(ART_WORDS.moss, true);

/** The metaprompt that turns a scene source into one image prompt, by image model and card kind. */
export const SCENE_METAPROMPTS: Readonly<Record<ArtFamily, Readonly<Record<CreatorKind, string>>>> =
  {
    moss: /* @__PURE__ */ sceneMetaprompts(ART_WORDS.moss),
    h3: /* @__PURE__ */ sceneMetaprompts(ART_WORDS.h3),
    ideogram: /* @__PURE__ */ sceneMetaprompts(ART_WORDS.ideogram),
    general: /* @__PURE__ */ sceneMetaprompts(ART_WORDS.general),
  };

/**
 * The metaprompt a scene picture's prompt is written with: of the moment, or
 * of the `photo` the chat talks about, in the family's own words. `layout`: a
 * profiled MOSS graph that takes places (`artLayout`).
 */
export function sceneMetaprompt(
  family: ArtFamily,
  kind: CreatorKind,
  {
    layout = false,
    photo,
    compact = false,
    fallback = false,
    passage = false,
  }: {
    layout?: boolean;
    photo?: PhotoKind | undefined;
    compact?: boolean;
    fallback?: boolean;
    /** The source quotes the passage to picture, instead of the excerpt's end. */
    passage?: boolean;
  } = {},
): string {
  if (photo !== undefined) return SCENE_ART_PROMPT(ART_WORDS[family], kind, layout, photo);
  const moment = compact
    ? SCENE_ART_PROMPT(ART_WORDS[family], kind, layout, undefined, true)
    : layout
      ? MOSS_SCENE_LAYOUTS[kind]
      : SCENE_METAPROMPTS[family][kind];
  if (passage) return `${PASSAGE_MOMENT}\n\n${moment}`;
  // The new request has the original excerpt but no history of the photo decision.
  return fallback
    ? `Leave the requested photo and everything it depicts out of the picture, even when someone holds it up or it appears on a screen. Describe the present surroundings and actions instead. Keep this exclusion even if the viewer can see the photo.\n\n${moment}`
    : moment;
}

/*
 * A passage the owner chose keeps the moment's instructions whole and moves
 * only the instant they describe. Who may be shown stays theirs to say.
 */
const PASSAGE_MOMENT =
  "The owner chose a passage of the excerpt to see, quoted in <passage>. Picture the instant that passage tells, not the end of the excerpt: the place, light, positions, actions, clothing and expressions are the passage's own, and what it leaves open comes from the turns just before it. Wherever the instructions below speak of the end of the excerpt or its latest turns, read the passage.";

/* A portrait of someone of the cast: who they are at a glance, from the chest up. */
const PERSON_ART_PROMPT = (
  w: ArtWords,
) => `You write image prompts for ${w.imageModel}. From the notes you receive on one person of a story, write one prompt for a vertical 2:3 ${w.photo} of that person, a plain portrait that shows who they are.

Use only what the notes say about the person's looks and temperament, and only what a ${w.photo} can show, with no invented features, people or text. The notes hold what is known so far: where they leave out a feature, choose an ordinary one that fits the rest, and never show that something is unknown. ${NAMES_RULE(w)}

${describePicture(w, w.photo, `at most ${w.words.scene} words`)}
1. The framing. The person alone, from the chest up, at eye level, the face clearly visible, looking at or just past the camera.
2. The person in three or four sentences, as the notes give them: ethnicity and phenotype, build, skin, face, eyes, hair and hairstyle, any visible marks or injuries, and an expression that fits the mood or, without one, the temperament. Then the clothing: the outfit the notes give, or ordinary clothing that fits the person and their world.
3. The place, in one short sentence: somewhere ordinary for this person, quiet behind them.
4. ${AVAILABLE_LIGHT("")}
5. The look: one of the looks below, in its own words, everything in focus, in the available light of step 4. Choose by the era the notes give, and take the snapshot unless another plainly fits. The framing of step 1 stays whatever the look.

${LOOKS(w, "scene")}

Rules: ${ETHNICITY_RULE("the notes")} Turn height and weight into plain words. ${w.skin} ${FORM_RULE(w)}

${answerFormat(w, "photo", null, true)}`;

/** The metaprompt that turns a cast person's notes (`castPersonNotes`) into one image prompt. */
export const PERSON_METAPROMPTS: Readonly<Record<ArtFamily, string>> = {
  moss: /* @__PURE__ */ PERSON_ART_PROMPT(ART_WORDS.moss),
  h3: /* @__PURE__ */ PERSON_ART_PROMPT(ART_WORDS.h3),
  ideogram: /* @__PURE__ */ PERSON_ART_PROMPT(ART_WORDS.ideogram),
  general: /* @__PURE__ */ PERSON_ART_PROMPT(ART_WORDS.general),
};

/*
 * MiniMax H3 Image reads an attached picture as <Picture 1> and expects the
 * prompt to say what the target image keeps from it, in the order its edit
 * guide gives: the source, the target, what is preserved, then the new
 * detail. The written scene prompt is that new detail, so the face reference
 * goes in front of it and the same prompt still runs alone on the text graph.
 * The description wins where it gives a look otherwise, as the scene
 * metaprompt lets the excerpt or the notes change hair, skin or kind. A
 * Group's portrait shows every subject, a scene only those present.
 */
const H3_SCENE_REFERENCE: Readonly<Record<"subject" | "group", string>> = {
  subject:
    "The person in <Picture 1> is <Subject 1>. The target image is a new photograph in another place and moment featuring <Subject 1> (and any other people the description names). <Subject 1> is partially preserved: the face, hair colour, skin tone and apparent age stay as <Picture 1> shows them wherever this description does not give them otherwise, while any other described person follows the description alone, and the pose, expression, clothing, framing, place and light are new and follow this description.",
  group:
    "<Picture 1> shows the card's subjects for the target image. The target image is a new photograph in another place and moment with the people the description names. Each person matching <Picture 1> is partially preserved: the face, hair colour, skin tone and apparent age stay as <Picture 1> shows that person, matched by the looks the description gives, wherever this description does not give them otherwise, while any other described person follows the description alone, and the pose, expression, clothing, framing, place and light are new and follow this description.",
};

/**
 * The reference prompt for prose families. A Scenario has no portrait
 * of its people and no reference.
 */
export function sceneReferencePrompt(
  family: Exclude<ArtFamily, "ideogram">,
  kind: CreatorKind,
  prompt: string,
): string {
  if (family === "moss" && kind === "subject")
    return `Create a new scene with the person in image 1. Use the picture for identity alone: keep that matching person's facial structure, age, hair, skin tone and distinguishing features wherever the description leaves them unchanged, and render any other described person purely from the description. Replace the pose, clothes, surroundings, light, viewpoint and framing with this scene. ${prompt}`;
  return family === "h3" && kind !== "scenario" ? `${H3_SCENE_REFERENCE[kind]} ${prompt}` : prompt;
}

/**
 * What the graph receives for a written answer, the realism line added, or
 * null for an answer its family cannot use. Always keep a standalone prompt for a worker that cannot
 * use the reference. A boxed cover's slots become boxes here.
 */
export function artWorkflowPrompts(
  family: ArtFamily,
  kind: CreatorKind,
  surface: "cover" | "scene",
  prompt: string,
  hasReference: boolean,
  composition: CreatorArtComposition = "regular",
  settings: Pick<EphemeraMeta, "mossTrigger" | "mossProfile"> = {},
  requirements: PictureRequirements = {},
): { prompt: string; referencePrompt?: string } | null {
  const reference =
    hasReference &&
    surface === "scene" &&
    kind !== "scenario" &&
    (family !== "moss" || kind === "subject");
  // A structured answer takes the POV keyword and the realism line inside its own fields.
  const { pov = false, photo = false } = requirements;
  const boxed = artLayout({ family, mossProfile: settings.mossProfile }, kind, surface, {
    composition,
    pov,
  });
  // JSON has no reader where the graph takes prose: the image model would paint its words.
  if (family !== "ideogram" && boxed === null && holdsJson(prompt)) return null;
  // Control words are never renderable content, even in a malformed answer.
  const sceneText = surface === "scene" ? prompt.toUpperCase() : "";
  if (sceneText.includes(PHOTO_FALLBACK)) return null;
  if (sceneText.includes("VIEW_ONLY")) {
    if (!pov || family === "ideogram" || !/^VIEW_ONLY(?:\s|$)/.test(prompt)) return null;
    const view = prompt.slice("VIEW_ONLY".length).trim();
    if (!/\p{L}/u.test(view) || view.includes("{") || /VIEW_ONLY/i.test(view)) return null;
    const text = withPov(view);
    if (family !== "moss") return { prompt: text };
    const caption = prefixed(text, settings.mossTrigger ?? "", pov);
    return estimatedImageTokens(caption) > 4096 ? null : { prompt: caption };
  }
  if (sceneText.includes("NO_PORTRAIT")) {
    if (
      surface !== "scene" ||
      !photo ||
      pov ||
      boxed !== null ||
      family === "ideogram" ||
      !/^NO_PORTRAIT(?:\s|$)/.test(prompt)
    )
      return null;
    const body = prompt.slice("NO_PORTRAIT".length).trim();
    if (!/\p{L}/u.test(body) || body.includes("{") || /NO_PORTRAIT/i.test(body)) return null;
    const text = withRealism(body);
    if (family !== "moss") return { prompt: text };
    const caption = prefixed(text, settings.mossTrigger ?? "", false);
    return estimatedImageTokens(caption) > 4096 ? null : { prompt: caption };
  }
  // A writer may escape the underscore or replace it with a space or hyphen.
  // Limit loose matching to a leading marker so ordinary prose stays intact.
  if (
    /^[^\p{L}\d{]*(?:view[\\_ -]*only|no[\\_ -]*portrait|current[\\_ -]*moment)\b/iu.test(sceneText)
  )
    return null;
  const prose = withRealism(pov ? withPov(prompt) : prompt);
  if (family !== "moss" && family !== "ideogram")
    return reference
      ? { prompt: prose, referencePrompt: sceneReferencePrompt(family, kind, prose) }
      : { prompt: prose };
  const expected =
    surface === "scene"
      ? { pov, photo, ...(pov && kind !== "group" ? { people: 1 } : {}) }
      : { ...requirements, diptych: kind === "subject" && composition === "diptych" };
  let compiled: { prompt: string; referencePrompt?: string } | null;
  if (family === "ideogram") {
    const poster = surface === "cover" && kind === "scenario";
    compiled = ideogramPrompts(
      prompt,
      reference ? "reference" : poster ? "poster" : "photo",
      expected,
    );
  } else {
    const size = renderSizeOf(family, surface);
    if (boxed !== null && boxed !== "scene") {
      const { mossTrigger, mossProfile } = settings;
      compiled = mossPrompts(prompt, boxed, size, expected, mossTrigger, !!mossProfile);
    } else {
      const scene =
        boxed === "scene"
          ? mossScenePrompts(prompt, size, expected, settings.mossTrigger)
          : { prompt: prefixed(prose, settings.mossTrigger ?? "", pov), prose };
      compiled = scene && {
        prompt: scene.prompt,
        ...(reference && scene.prose
          ? { referencePrompt: sceneReferencePrompt(family, kind, scene.prose) }
          : {}),
      };
    }
  }
  const limit = family === "ideogram" ? 2048 : 4096;
  if (
    !compiled ||
    estimatedImageTokens(compiled.prompt) > limit ||
    (compiled.referencePrompt && estimatedImageTokens(compiled.referencePrompt) > limit)
  )
    return null;
  return compiled;
}
