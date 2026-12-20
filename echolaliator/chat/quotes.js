// Short things people have said about language and meaning. Sometimes the
// chat tries to say one of them with the words and syllables it has.
export const QUOTES = [
  ['The limits of my language mean the limits of my world.', 'Ludwig Wittgenstein'],
  ['Whereof one cannot speak, thereof one must be silent.', 'Ludwig Wittgenstein'],
  ['The meaning of a word is its use in the language.', 'Ludwig Wittgenstein'],
  ['If a lion could talk, we could not understand him.', 'Ludwig Wittgenstein'],
  ['Uttering a word is like striking a note on the keyboard of the imagination.', 'Ludwig Wittgenstein'],
  ['Philosophy is a battle against the bewitchment of our intelligence by means of language.', 'Ludwig Wittgenstein'],
  ['Language is the house of being.', 'Martin Heidegger'],
  ['In language there are only differences.', 'Ferdinand de Saussure'],
  ['There is nothing outside the text.', 'Jacques Derrida'],
  ['A map is not the territory.', 'Alfred Korzybski'],
  ['The medium is the message.', 'Marshall McLuhan'],
  ['When I use a word, it means just what I choose it to mean.', 'Humpty Dumpty, in Lewis Carroll'],
  ['Colorless green ideas sleep furiously.', 'Noam Chomsky'],
  ['Words, words, words.', 'Hamlet, in Shakespeare'],
  ['What’s in a name?', 'Juliet, in Shakespeare'],
  ['Rose is a rose is a rose is a rose.', 'Gertrude Stein'],
  ['The name that can be named is not the eternal name.', 'Lao Tzu'],
  ['Language is fossil poetry.', 'Ralph Waldo Emerson'],
  ['Language is a virus from outer space.', 'William S. Burroughs'],
  ['Meanings just ain’t in the head.', 'Hilary Putnam'],
  ['This is not a pipe.', 'René Magritte'],
  ['The unconscious is structured like a language.', 'Jacques Lacan'],
  ['I have nothing to say and I am saying it.', 'John Cage'],
  ['Language is a skin.', 'Roland Barthes'],
  ['Every word is like an unnecessary stain on silence and nothingness.', 'Samuel Beckett'],
  ['If thought corrupts language, language can also corrupt thought.', 'George Orwell'],
  ['To say something is to do something.', 'J. L. Austin'],
  ['Language is a social art.', 'W. V. O. Quine'],
  ['Language makes infinite use of finite means.', 'Wilhelm von Humboldt'],
].map(([text, by]) => ({ text, by }));

// A word as it is looked up: lower case, letters only.
export const plain = (w) => w.toLowerCase().replace(/[’']/g, "'").replace(/[^a-z']/g, '').replace(/^'+|'+$/g, '');

// Roughly how many syllables an English word has: its groups of vowels.
export function syllableCount(word) {
  let w = plain(word).replace(/'/g, '');
  if (!w) return 0;
  if (w.length <= 3) return 1;
  w = w.replace(/(?:[^laeiouy]es|[^aeiouy]e)$/, (m) => m[0]).replace(/^y/, '');
  const groups = w.match(/[aeiouy]+/g);
  return Math.max(1, groups ? groups.length : 1);
}
