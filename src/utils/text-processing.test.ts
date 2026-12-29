import { describe, it, expect } from 'vitest';
import { extractWordsFromDoc } from './text-processing';
import { parseCss, resolveDocumentStyles } from './epub-css';

describe('extractWordsFromDoc', () => {
  it('should extract words from a simple paragraph', () => {
    const html = '<p>Hello world.</p>';
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const words = extractWordsFromDoc(doc);

    expect(words).toHaveLength(2);
    expect(words[0]).toEqual({ text: 'Hello', isParagraphStart: true, isSentenceStart: true });
    expect(words[1]).toEqual({ text: 'world.', isParagraphStart: false, isSentenceStart: false });
  });

  it('should handle multiple paragraphs', () => {
    const html = '<p>First para.</p><p>Second para.</p>';
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const words = extractWordsFromDoc(doc);

    expect(words).toHaveLength(4);
    expect(words[0].text).toBe('First');
    expect(words[0].isParagraphStart).toBe(true);
    
    expect(words[2].text).toBe('Second');
    expect(words[2].isParagraphStart).toBe(true);
  });

  it('should identify sentence starts correctly', () => {
    const html = '<p>Hello. This is a test! Is it working? Yes.</p>';
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const words = extractWordsFromDoc(doc);

    const sentenceStarts = words.filter(w => w.isSentenceStart).map(w => w.text);
    expect(sentenceStarts).toEqual(['Hello.', 'This', 'Is', 'Yes.']);
  });

  it('should handle block elements like DIV and H1', () => {
    const html = '<h1>Title</h1><div>Content inside div.</div>';
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const words = extractWordsFromDoc(doc);

    expect(words[0].text).toBe('Title');
    expect(words[0].isParagraphStart).toBe(true);
    
    expect(words[1].text).toBe('Content');
    expect(words[1].isParagraphStart).toBe(true);
  });

  it('should handle inline elements without breaking paragraphs', () => {
    const html = '<p>This is <b>bold</b> text.</p>';
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const words = extractWordsFromDoc(doc);

    expect(words.map(w => w.text)).toEqual(['This', 'is', 'bold', 'text.']);
    // "bold" should not be a paragraph start
    expect(words[2].isParagraphStart).toBe(false);
  });

  it('should handle em-dashes and en-dashes', () => {
    const html = '<p>Word—connected – separated</p>';
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const words = extractWordsFromDoc(doc);

    const texts = words.map(w => w.text);
    // "Word—connected" -> "Word", "—", "connected"
    expect(texts).toContain('Word');
    expect(texts).toContain('—');
    expect(texts).toContain('connected');
    expect(texts).toContain('–');
  });

  it('should handle nested block elements', () => {
    const html = '<div>Outer <div>Inner</div> Outer again</div>';
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const words = extractWordsFromDoc(doc);

    expect(words.map(w => w.text)).toEqual(['Outer', 'Inner', 'Outer', 'again']);
    expect(words[0].isParagraphStart).toBe(true);
    expect(words[1].isParagraphStart).toBe(true); // Inner div start
    expect(words[2].isParagraphStart).toBe(true); // After inner div
  });

  it('should handle punctuation at end of sentence', () => {
    const html = '<p>End with quote." New sentence.</p>';
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const words = extractWordsFromDoc(doc);

    expect(words[3].text).toBe('New');
    expect(words[3].isSentenceStart).toBe(true);
  });

  it('should handle curly-quote sentence boundaries and not falsely split on ellipses', () => {
    const curlyDoc = new DOMParser().parseFromString('<p>“Hello.” Next sentence.</p>', 'text/html');
    const curlyWords = extractWordsFromDoc(curlyDoc);
    const nextWord = curlyWords.find(w => w.text === 'Next');
    expect(nextWord?.isSentenceStart).toBe(true);

    const ellipsisDoc = new DOMParser().parseFromString('<p>Wait... next word.</p>', 'text/html');
    const ellipsisWords = extractWordsFromDoc(ellipsisDoc);
    const afterEllipsis = ellipsisWords.find(w => w.text === 'next');
    expect(afterEllipsis?.isSentenceStart).toBe(false);
  });
  
  it('should handle BR tags as paragraph breaks', () => {
      const html = '<p>Line one.<br>Line two.</p>';
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const words = extractWordsFromDoc(doc);
      
      expect(words[0].text).toBe('Line');
      expect(words[2].text).toBe('Line');
      
      expect(words[2].isParagraphStart).toBe(true);
  });

  it('should split hyphenated words, keeping the hyphen on the preceding word', () => {
    const html = '<p>The well-known multi-hyphenated-word is here.</p>';
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const words = extractWordsFromDoc(doc);

    const texts = words.map(w => w.text);
    expect(texts).toEqual([
      'The', 'well-', 'known', 'multi-', 'hyphenated-', 'word', 'is', 'here.'
    ]);
  });

  it('should split ellipses into standalone tokens', () => {
    const html = '<p>Word...word word... word word . . . word word…word</p>';
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const words = extractWordsFromDoc(doc);

    const texts = words.map(w => w.text);
    // Standardizing all to "..." as per plan
    expect(texts).toEqual([
      'Word', '...', 'word', 'word', '...', 'word', 'word', '...', 'word', 'word', '...', 'word'
    ]);
  });
});

describe('extractWordsFromDoc formatting', () => {
  const parse = (html: string) =>
    extractWordsFromDoc(new DOMParser().parseFromString(html, 'text/html'));

  it('marks italic and bold words', () => {
    const words = parse('<p>Plain <em>emphasised words</em> and <strong>strong</strong> ones.</p>');

    expect(words.map(w => w.text)).toEqual([
      'Plain', 'emphasised', 'words', 'and', 'strong', 'ones.'
    ]);
    expect(words.filter(w => w.isItalic).map(w => w.text)).toEqual(['emphasised', 'words']);
    expect(words.filter(w => w.isBold).map(w => w.text)).toEqual(['strong']);
  });

  it('detects styling from inline styles and spelled-out class names', () => {
    const words = parse(
      '<p><span style="font-style: italic">slanted</span> ' +
      '<span style="font-weight:700">heavy</span> ' +
      '<span class="text italic">classy</span> ' +
      '<span class="calibre4">plain</span></p>'
    );

    expect(words.filter(w => w.isItalic).map(w => w.text)).toEqual(['slanted', 'classy']);
    expect(words.filter(w => w.isBold).map(w => w.text)).toEqual(['heavy']);
  });

  it('keeps words whole when formatting starts or ends mid-word', () => {
    const words = parse('<p>He said <em>no</em>. That was <em>un</em>believable.</p>');

    expect(words.map(w => w.text)).toEqual(['He', 'said', 'no.', 'That', 'was', 'unbelievable.']);
    expect(words.find(w => w.text === 'no.')?.isItalic).toBe(true);
    expect(words.find(w => w.text === 'unbelievable.')?.isItalic).toBe(true);
  });

  it('records heading levels', () => {
    const words = parse('<h1>Part One</h1><h3>A section</h3><p>Body text.</p>');

    expect(words[0]).toMatchObject({ text: 'Part', isHeading: true, headingLevel: 1 });
    expect(words[2]).toMatchObject({ text: 'A', isHeading: true, headingLevel: 3 });
    expect(words[4].isHeading).toBeUndefined();
    expect(words[4].headingLevel).toBeUndefined();
  });

  it('records blockquote nesting', () => {
    const words = parse('<p>Before.</p><blockquote><p>Quoted line.</p></blockquote><p>After.</p>');

    expect(words.filter(w => w.quoteLevel === 1).map(w => w.text)).toEqual(['Quoted', 'line.']);
    expect(words.find(w => w.text === 'After.')?.quoteLevel).toBeUndefined();
  });

  it('records nested blockquotes', () => {
    const words = parse('<blockquote><p>Outer.</p><blockquote><p>Inner.</p></blockquote></blockquote>');

    expect(words.find(w => w.text === 'Outer.')?.quoteLevel).toBe(1);
    expect(words.find(w => w.text === 'Inner.')?.quoteLevel).toBe(2);
  });

  it('marks list items with bullets and numbers', () => {
    const words = parse('<ul><li>First item</li><li>Second</li></ul><ol start="3"><li>Third</li><li>Fourth</li></ol>');

    expect(words.filter(w => w.listMarker).map(w => `${w.listMarker} ${w.text}`)).toEqual([
      '• First', '• Second', '3. Third', '4. Fourth'
    ]);
    expect(words.every(w => w.listLevel === 1)).toBe(true);
    expect(words.find(w => w.text === 'item')?.listMarker).toBeUndefined();
  });

  it('starts a new paragraph for each list item', () => {
    const words = parse('<ul><li>First item</li><li>Second item</li></ul>');

    expect(words.filter(w => w.isParagraphStart).map(w => w.text)).toEqual(['First', 'Second']);
  });

  it('does not leak formatting past its element', () => {
    const words = parse('<blockquote><p><em>Quoted.</em></p></blockquote><p>Plain again.</p>');

    const after = words.find(w => w.text === 'Plain');
    expect(after?.quoteLevel).toBeUndefined();
    expect(after?.isItalic).toBeUndefined();
  });

  describe('source spacing', () => {
    /** Rebuilds the source text the way paginated rendering draws a page. */
    const rejoin = (words: ReturnType<typeof parse>) =>
      words.map((w, i) => (i > 0 && !w.glueLeft ? ' ' : '') + w.text).join('');

    it('splits hyphenated words for RSVP but rejoins them on a page', () => {
      const words = parse('<p>His body-language was shiny-edged.</p>');

      expect(words.map(w => w.text)).toEqual(['His', 'body-', 'language', 'was', 'shiny-', 'edged.']);
      expect(rejoin(words)).toBe('His body-language was shiny-edged.');
    });

    it('keeps dashes as their own token without inventing spaces', () => {
      const words = parse('<p>The robot—the one moving—keeps going.</p>');

      expect(words.map(w => w.text)).toEqual(
        ['The', 'robot', '—', 'the', 'one', 'moving', '—', 'keeps', 'going.']
      );
      expect(rejoin(words)).toBe('The robot—the one moving—keeps going.');
    });

    it('leaves real spaces alone', () => {
      const words = parse('<p>An em dash — spaced out — here.</p>');

      expect(rejoin(words)).toBe('An em dash — spaced out — here.');
    });

    it('glues an ellipsis to the word it followed', () => {
      const words = parse('<p>I… I\'m not sure.</p>');

      expect(words.map(w => w.text)).toEqual(['I', '...', "I'm", 'not', 'sure.']);
      expect(rejoin(words)).toBe("I... I'm not sure.");
    });

    it('never glues the first word of a paragraph to the last of the one before', () => {
      const words = parse('<p>Ends with—</p><p>Starts here.</p>');

      expect(words.find(w => w.text === 'Starts')?.glueLeft).toBeUndefined();
    });
  });

  describe('book stylesheets', () => {
    const parseStyled = (html: string, css: string) => {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      return extractWordsFromDoc(doc, {
        styles: resolveDocumentStyles(doc, parseCss([css])),
      });
    };

    it('marks a run the book set in a different family', () => {
      const words = parseStyled(
        '<p>He said <span class="special">Now haste</span> and left.</p>',
        'span.special { font-family: sans-serif; }'
      );

      expect(words.filter(w => w.face).map(w => w.text)).toEqual(['Now', 'haste']);
      expect(words.find(w => w.text === 'Now')?.face).toBe('sans');
    });

    it('leaves runs that match the book\'s own base family unmarked', () => {
      const words = parseStyled(
        '<p>Plain <span class="q">quoted</span> text.</p>',
        'body { font-family: Georgia, serif; } span.q { font-family: "Times New Roman", serif; }'
      );

      expect(words.some(w => w.face)).toBe(false);
    });

    it('reads emphasis from a class the stylesheet defines', () => {
      const words = parseStyled(
        '<p>A <span class="calibre7">stressed</span> word.</p>',
        '.calibre7 { font-style: italic; }'
      );

      expect(words.find(w => w.text === 'stressed')?.isItalic).toBe(true);
      expect(words.find(w => w.text === 'word.')?.isItalic).toBeUndefined();
    });

    it('carries paragraph indent and spacing on the opening word', () => {
      const words = parseStyled(
        '<p class="noindent">First para.</p><p>Second para.</p>',
        'p { margin: 0; text-indent: 20pt; } p.noindent { text-indent: 0; }'
      );

      const first = words.find(w => w.text === 'First')!;
      const second = words.find(w => w.text === 'Second')!;
      expect(first.paraIndentEm).toBe(0);
      expect(second.paraIndentEm).toBeCloseTo(1.667, 2);
      expect(second.paraSpaceBelowEm).toBe(0);
      // Only the word that opens the paragraph carries the metrics
      expect(words.find(w => w.text === 'para.')?.paraIndentEm).toBeUndefined();
    });
  });

  describe('images and captions', () => {
    it('extracts figure + figcaption without duplicating caption words', () => {
      const html = `
        <p>Before image.</p>
        <figure>
          <img src="images/job.jpg" alt="A messy job" />
          <figcaption>Figure 1: Cleaning up the spill.</figcaption>
        </figure>
        <p>After image.</p>
      `;
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const words = extractWordsFromDoc(doc);

      expect(words.map(w => w.text)).toEqual([
        'Before', 'image.', '[Image: A messy job]', 'After', 'image.',
      ]);
      const img = words[2];
      expect(img.isImage).toBe(true);
      expect(img.imageSrc).toBe('images/job.jpg');
      expect(img.imageAlt).toBe('A messy job');
      expect(img.imageCaption).toBe('Figure 1: Cleaning up the spill.');
      expect(img.isParagraphStart).toBe(true);
      expect(words[3].isParagraphStart).toBe(true);
    });

    it('extracts inline <br> captions inside an illustration paragraph', () => {
      const html = `
        <p class="illust"><span><img src="../Images/04_Chap3.jpg" alt="" /></span><br/><br/><span>Sit dolore magna aliqua.</span></p>
        <p>Next paragraph.</p>
      `;
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const words = extractWordsFromDoc(doc);

      expect(words.map(w => w.text)).toEqual(['[Image]', 'Next', 'paragraph.']);
      expect(words[0].isImage).toBe(true);
      expect(words[0].imageCaption).toBe('Sit dolore magna aliqua.');
    });

    it('extracts adjacent caption paragraphs after an image-only paragraph', () => {
      const html = `
        <p class="sgc1"><img src="../Images/03_Chap2.jpg" /></p>
        <p class="illust"><span>Anim non sit aliquip</span></p>
        <p>Body text resumes.</p>
      `;
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const words = extractWordsFromDoc(doc);

      expect(words.map(w => w.text)).toEqual(['[Image]', 'Body', 'text', 'resumes.']);
      expect(words[0].imageCaption).toBe('Anim non sit aliquip');
    });

    it('does not swallow body text as caption when an image precedes text without <br> or caption class', () => {
      const html = '<p><img src="dropcap.png" />Once upon a time.</p>';
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const words = extractWordsFromDoc(doc);

      expect(words.map(w => w.text)).toEqual(['[Image]', 'Once', 'upon', 'a', 'time.']);
      expect(words[0].imageCaption).toBeUndefined();
    });

    it('resolves image URLs and dimensions from options.images and supports SVG <image>', () => {
      const html = '<svg><image href="pic.png" /></svg>';
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const images = new Map([
        ['pic.png', { src: 'blob:http://localhost/123', width: 800, height: 600 }],
      ]);
      const words = extractWordsFromDoc(doc, { images });

      expect(words).toHaveLength(1);
      expect(words[0].isImage).toBe(true);
      expect(words[0].imageSrc).toBe('blob:http://localhost/123');
      expect(words[0].imageWidth).toBe(800);
      expect(words[0].imageHeight).toBe(600);
    });
  });
});
