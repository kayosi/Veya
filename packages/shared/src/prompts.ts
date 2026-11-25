/**
 * Conversation prompts. A small curated list, chosen by calendar day (UTC) with no database and no
 * personalisation: everyone sees the same prompt, so it gives people something to talk about
 * together rather than a private nudge. Answering is always optional and nothing is sent to anyone.
 */
export interface Prompt {
  id: string;
  text: string;
}
export const DAILY_TAG = "dailytopic";
export const WEEKLY_TAG = "musicalchallenge";

export const DAILY_PROMPTS: readonly Prompt[] = [
  "What is a small thing that made you smile this week?",
  "Which word from your language is hard to translate, and what does it mean?",
  "What song takes you straight back to a specific place?",
  "What is something you learned recently that surprised you?",
  "Describe your morning in three sentences.",
  "What is a skill you would love to learn, and why that one?",
  "Who taught you something important without meaning to?",
  "What does a perfect ordinary day look like for you?",
  "What is a tradition from your family or town that you love?",
  "What is a book, film or show you keep recommending?",
  "What is the kindest thing a stranger has done for you?",
  "If you could have dinner with anyone from history, who and what would you ask?",
  "What is something you changed your mind about?",
  "What sound do you find calming?",
  "What is a food that tastes like home to you?",
  "What is a question you wish people asked you more often?",
  "What is the best advice you have received?",
  "Teach us a phrase in your language that is useful when travelling.",
  "What are you looking forward to?",
  "What is a place you want everyone to visit once?",
  "What technology do you think makes people closer, and what pulls them apart?",
  "What is something you are proud of that nobody sees?",
  "Which everyday object do you think is a great invention?",
  "What is a hobby that makes you lose track of time?",
  "What is a philosophical question you keep coming back to?",
  "How do people greet each other where you live?",
  "What music did you grow up with?",
  "What is something that is harder than it looks?",
  "What would you like to say thank you for?",
  "What is a story your grandparents told?",
  "What does 'home' mean to you?",
  "What is a small ritual that helps you start or end the day?",
  "Which festival or celebration do you enjoy most, and why?",
  "What is a mistake that taught you something valuable?",
  "What do you wish more people understood about your culture?",
  "What is your favourite way to spend time with a friend?",
  "What is a word or phrase you overuse?",
  "What is something you would tell your younger self?",
  "What are you curious about right now?",
  "What is the most interesting conversation you have had lately?",
].map((text, i) => ({ id: `d${i + 1}`, text }));

export const WEEKLY_CHALLENGES: readonly Prompt[] = [
  "Say your favourite sentence and make it melodic.",
  "Introduce yourself in a rhythm: say your name and where you are from in time with a beat.",
  "Tell a one-line story and let the musical voice carry the emotion.",
  "Say 'good morning' in your language, harmonised.",
  "Recite a proverb from your culture with a musical voice.",
  "Describe the weather today as if it were a song chorus.",
  "Read a line of your own writing and give it a tune.",
  "Say three things you are grateful for, one note higher each time.",
  "Count to ten in your language, rhythmically.",
  "Tell us the name of a street you love, melodically.",
  "Say a short greeting for someone who needs cheering up.",
  "Describe your favourite food in a sing-song voice.",
].map((text, i) => ({ id: `w${i + 1}`, text }));

const DAY_MS = 86_400_000;
const EPOCH_MONDAY = Date.UTC(2024, 0, 1); // 2024-01-01 was a Monday

export function dayNumber(d: Date): number {
  return Math.floor(d.getTime() / DAY_MS);
}
export function dailyPrompt(d: Date): Prompt {
  return DAILY_PROMPTS[dayNumber(d) % DAILY_PROMPTS.length] as Prompt;
}
/** The challenge runs Monday to Sunday (UTC). */
export function weeklyChallenge(d: Date): Prompt & { startsAt: string; endsAt: string } {
  const week = Math.floor((d.getTime() - EPOCH_MONDAY) / (7 * DAY_MS));
  const start = EPOCH_MONDAY + week * 7 * DAY_MS;
  return {
    ...(WEEKLY_CHALLENGES[
      ((week % WEEKLY_CHALLENGES.length) + WEEKLY_CHALLENGES.length) % WEEKLY_CHALLENGES.length
    ] as Prompt),
    startsAt: new Date(start).toISOString(),
    endsAt: new Date(start + 7 * DAY_MS).toISOString(),
  };
}
export interface PromptsDto {
  daily: Prompt & { tag: string; answers: number };
  weekly: Prompt & { tag: string; startsAt: string; endsAt: string; answers: number };
}
