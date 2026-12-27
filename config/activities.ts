export interface ActivityDef {
  id: string;
  cat: 'kahani' | 'geet' | 'khel';
  t: [string, string];
  area: [string, string];
  min: number;
  max: number;
  mat: [string, string];
  s: [string, string][];
}

export const ACTIVITY_LIBRARY: ActivityDef[] = [
  {
    id: 'a1',
    cat: 'kahani',
    t: ['प्यासा कौआ', 'The Thirsty Crow'],
    area: ['भाषा', 'Language'],
    min: 3,
    max: 6,
    mat: ['गिलास, कंकड़, थोड़ा पानी', 'A glass, pebbles, a little water'],
    s: [
      ['गिलास और कंकड़ दिखाकर कहानी शुरू करें।', 'Show the glass and pebbles and begin the story.'],
      ['बच्चों से पूछें: कौआ पानी तक कैसे पहुँचेगा?', 'Ask: how will the crow reach the water?'],
      ['हर बच्चा एक कंकड़ डाले और पानी ऊपर आते देखे।', 'Each child drops in a pebble and watches the water rise.'],
      ['अंत में पूछें: इस कहानी से हमने क्या सीखा?', 'End by asking: what did we learn from this story?'],
    ],
  },
  {
    id: 'a2',
    cat: 'kahani',
    t: ['खरगोश और कछुआ', 'The Hare and the Tortoise'],
    area: ['सामाजिक', 'Social'],
    min: 4,
    max: 6,
    mat: ['कुछ नहीं', 'Nothing needed'],
    s: [
      ['कहानी सुनाएँ और बच्चों से कछुए की धीमी चाल करवाएँ।', 'Tell the story and let children walk slowly like the tortoise.'],
      ['फिर खरगोश की तेज़ चाल और सोने का अभिनय कराएँ।', 'Then act out the hare running fast and falling asleep.'],
      ['पूछें: रेस कौन जीता और क्यों?', 'Ask: who won the race, and why?'],
    ],
  },
  {
    id: 'a3',
    cat: 'kahani',
    t: ['लोमड़ी और खट्टे अंगूर', 'The Fox and the Sour Grapes'],
    area: ['भाषा', 'Language'],
    min: 4,
    max: 6,
    mat: ['कुछ नहीं', 'Nothing needed'],
    s: [
      ['अंगूर तक पहुँचने की कोशिश का हाव-भाव करके कहानी सुनाएँ।', 'Tell the story with actions of reaching for the grapes.'],
      ['बच्चों से पूछें: लोमड़ी ने अंगूर को खट्टा क्यों कहा?', 'Ask: why did the fox call the grapes sour?'],
      ['बच्चे अपनी पसंद का फल बताएँ और उसका स्वाद बोलें।', 'Children name a favourite fruit and say how it tastes.'],
    ],
  },
  {
    id: 'g1',
    cat: 'geet',
    t: ['मछली जल की रानी है', 'Machhli Jal Ki Rani Hai'],
    area: ['शारीरिक', 'Physical'],
    min: 3,
    max: 5,
    mat: ['कुछ नहीं', 'Nothing needed'],
    s: [
      ['सब गोल घेरे में बैठें।', 'Everyone sits in a circle.'],
      ['हाथों से लहरें और मछली की तैरने की चाल बनाएँ।', 'Make waves and a swimming fish with your hands.'],
      ['गीत दो बार दोहराएँ, दूसरी बार तेज़ गति से।', 'Repeat the rhyme twice, faster the second time.'],
    ],
  },
  {
    id: 'g2',
    cat: 'geet',
    t: ['चंदा मामा', 'Chanda Mama'],
    area: ['भाषा', 'Language'],
    min: 3,
    max: 5,
    mat: ['कागज़ का गोल चाँद (वैकल्पिक)', 'A paper moon (optional)'],
    s: [
      ['चाँद दिखाएँ या हाथों से गोल आकार बनाएँ।', 'Show a moon or make a circle with your hands.'],
      ['गीत गाते हुए ऊपर आसमान की ओर इशारा करें।', 'Point up at the sky while singing.'],
      ['पूछें: चाँद कब दिखता है, दिन में या रात में?', 'Ask: when do we see the moon, day or night?'],
    ],
  },
  {
    id: 'g3',
    cat: 'geet',
    t: ['अंग पहचानो गीत', 'Body Parts Action Song'],
    area: ['शारीरिक', 'Physical'],
    min: 3,
    max: 5,
    mat: ['कुछ नहीं', 'Nothing needed'],
    s: [
      ['सिर, कंधे, घुटने और पैर पर हाथ रखते हुए गीत बनाएँ।', 'Touch head, shoulders, knees and feet while singing.'],
      ['धीरे से शुरू करें, फिर रफ़्तार बढ़ाएँ।', 'Start slowly, then speed up.'],
      ['बच्चों को अगला अंग खुद बोलने दें।', 'Let children call out the next body part.'],
    ],
  },
  {
    id: 'g4',
    cat: 'geet',
    t: ['आलू कचालू', 'Aloo Kachaloo'],
    area: ['भाषा', 'Language'],
    min: 3,
    max: 6,
    mat: ['कुछ नहीं', 'Nothing needed'],
    s: [
      ['घुटनों पर बैठकर ताल दें।', 'Sit down and keep the beat on your knees.'],
      ['हर पंक्ति पर बच्चे ताली बजाएँ।', 'Children clap on every line.'],
      ['आख़िर में बच्चे अपनी पसंद की सब्ज़ी का नाम जोड़ें।', 'At the end, children add a vegetable of their choice.'],
    ],
  },
  {
    id: 'k1',
    cat: 'khel',
    t: ['रंग खोजो', 'Find the Colour'],
    area: ['संज्ञानात्मक', 'Thinking'],
    min: 3,
    max: 6,
    mat: ['कमरे की चीज़ें', 'Things in the room'],
    s: [
      ['एक रंग बोलें, जैसे लाल।', 'Call out a colour, such as red.'],
      ['बच्चे कमरे में उस रंग की चीज़ ढूँढकर लाएँ या छुएँ।', 'Children find or touch something of that colour.'],
      ['हर बार नया रंग बोलें।', 'Call a new colour each round.'],
    ],
  },
  {
    id: 'k2',
    cat: 'khel',
    t: ['गिनती की छलाँग', 'Counting Hops'],
    area: ['गणित', 'Maths'],
    min: 4,
    max: 6,
    mat: ['खड़िया', 'Chalk'],
    s: [
      ['ज़मीन पर 1 से 10 तक खड़िया से लिखें।', 'Draw boxes numbered 1 to 10 on the ground with chalk.'],
      ['बच्चा एक-एक खाने में कूदते हुए ज़ोर से गिने।', 'The child hops box to box, counting aloud.'],
      ['बड़े बच्चों से कहें: 5 के बाद 3 कदम और चलो।', 'For older children: after 5, hop 3 more.'],
    ],
  },
  {
    id: 'k3',
    cat: 'khel',
    t: ['छाँटो और गिनो', 'Sort and Count'],
    area: ['गणित', 'Maths'],
    min: 3,
    max: 5,
    mat: ['पत्ते, कंकड़, बीज, तीन टोकरियाँ', 'Leaves, pebbles, seeds, three baskets'],
    s: [
      ['तीनों चीज़ें मिलाकर रखें।', 'Mix the three kinds of things together.'],
      ['बच्चे उन्हें अलग-अलग टोकरी में छाँटें।', 'Children sort them into separate baskets.'],
      ['हर टोकरी की चीज़ें साथ मिलकर गिनें।', 'Count each basket together.'],
    ],
  },
  {
    id: 'k4',
    cat: 'khel',
    t: ['आवाज़ पहचानो', 'Guess the Sound'],
    area: ['संज्ञानात्मक', 'Thinking'],
    min: 3,
    max: 6,
    mat: ['घंटी, थाली, चम्मच', 'A bell, a plate, a spoon'],
    s: [
      ['बच्चे आँखें बंद करें।', 'Children close their eyes.'],
      ['आप कोई आवाज़ करें: घंटी, ताली या थाली।', 'Make a sound: bell, clap or plate.'],
      ['बच्चा बताए कि आवाज़ किसकी थी।', 'A child says what made the sound.'],
    ],
  },
  {
    id: 'k5',
    cat: 'khel',
    t: ['मेरे नाम की पहली ध्वनि', 'First Sound of My Name'],
    area: ['भाषा', 'Language'],
    min: 5,
    max: 6,
    mat: ['कुछ नहीं', 'Nothing needed'],
    s: [
      ['एक बच्चे का नाम धीरे-धीरे बोलें।', 'Say one child\'s name slowly.'],
      ['पूछें: नाम किस आवाज़ से शुरू होता है?', 'Ask: what sound does the name start with?'],
      ['जिन बच्चों के नाम उसी आवाज़ से शुरू हों, वे खड़े हो जाएँ।', 'Children whose names start with the same sound stand up.'],
    ],
  },
];
