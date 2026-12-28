// What results show for an athlete, by the competition type:
//   national       the club
//   international  the 3-letter country code
//   mixed          the country code for athletes from another country than the
//                  competition's country, the club for the others
// Falls back to whichever of the two the athlete has.
const TYPES = ['national', 'international', 'mixed'];

function teamOf(competition, athlete) {
  const type = TYPES.includes(competition && competition.competition_type) ? competition.competition_type : 'national';
  const country = (athlete.country_code || '').toUpperCase();
  const club = athlete.club || '';
  const home = ((competition && competition.country_code) || '').toUpperCase();
  let nation;
  if (type === 'international') nation = true;
  else if (type === 'mixed') nation = Boolean(country && home && country !== home);
  else nation = false;
  if (nation && !country) nation = false;
  if (!nation && !club && country) nation = true;
  return nation ? { kind: 'nation', text: country } : { kind: 'club', text: club };
}

// Column heading key for the competition type.
const headingKey = (competition) => ({
  international: 'print.nation', mixed: 'print.clubNation'
}[competition && competition.competition_type] || 'print.club');

module.exports = { teamOf, headingKey, TYPES };
