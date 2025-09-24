import OpenAI from 'openai';
import { config } from '../config.js';
import { PromptLoader } from '../utils/promptLoader.js';

export class ContentAnalysisService {
  constructor() {
    this.openai = new OpenAI({
      apiKey: config.openai.apiKey
    });
  }

  async analyzeContent(transcription, videoMetadata) {
    try {
      console.log('Analyzing content for viral clips...');

      // Check if we need to chunk the analysis due to token limits
      const tokenCount = this.estimateTokenCount(transcription, videoMetadata);
      const MAX_TOKENS = 8000; // Conservative limit to stay under 10k token rate limit

      let analysis;
      if (tokenCount > MAX_TOKENS) {
        console.log(`Large transcript (${tokenCount} tokens), chunking analysis...`);
        analysis = await this.analyzeContentInChunks(transcription, videoMetadata);
      } else {
        console.log(`Token count OK (${tokenCount}), analyzing directly`);
        analysis = await this.analyzeSingleContent(transcription, videoMetadata);
      }

      // Validate and enhance the clips
      const enhancedClips = this.enhanceClipRecommendations(analysis.clips, transcription);

      console.log(`Found ${enhancedClips.length} potential clips`);

      return {
        ...analysis,
        clips: enhancedClips
      };
    } catch (error) {
      throw new Error(`Content analysis failed: ${error.message}`);
    }
  }

  async buildAnalysisPrompt(transcription, videoMetadata) {
    const clipCountConfig = PromptLoader.parseClipCount(config.analysis.clipCount);

    const variables = {
      model: config.analysis.model,
      clipCount: clipCountConfig.max, // Use max count as the target number
      minDuration: config.video.minDuration,
      maxDuration: config.video.maxDuration,
      title: videoMetadata.title,
      duration: videoMetadata.duration,
      uploader: videoMetadata.uploader,
      transcript: this.formatTranscriptForAnalysis(transcription)
    };

    return await PromptLoader.loadPrompt(config.analysis.promptFile, variables);
  }

  formatTranscriptForAnalysis(transcription) {
    // Create indexed transcript for precise clip extraction
    if (transcription.words && transcription.words.length > 0) {
      return this.createIndexedTranscript(transcription);
    }

    // Fallback to segment-based format
    return transcription.segments
      .map(segment => `[${this.formatTime(segment.start)}-${this.formatTime(segment.end)}] ${segment.text}`)
      .join('\n');
  }

  createIndexedTranscript(transcription) {
    try {
      let indexedText = "INDEXED TRANSCRIPT (use word indices for precise clip boundaries):\n\n";

      // Add word-by-word indexed content
      if (transcription.words && transcription.words.length > 0) {
        transcription.words.forEach((word, index) => {
          const timeLabel = index % 10 === 0 ? ` [${this.formatTime(word.start)}]` : '';
          const wordText = word.word || `[word_${index}]`;
          indexedText += `${index}: ${wordText}${timeLabel}\n`;
        });
      } else {
        indexedText += "(No word-level data available)\n";
      }

      indexedText += "\n\nFULL TEXT FOR CONTEXT:\n";
      if (transcription.segments && transcription.segments.length > 0) {
        indexedText += transcription.segments
          .map(segment => `[${this.formatTime(segment.start)}-${this.formatTime(segment.end)}] ${segment.text}`)
          .join('\n');
      } else {
        indexedText += transcription.text || "(No transcript text available)";
      }

      return indexedText;
    } catch (error) {
      console.error('Error creating indexed transcript:', error.message);
      // Fallback to simple text format
      return `TRANSCRIPT:\n${transcription.text || "No transcript available"}`;
    }
  }

  formatTime(seconds) {
    const minutes = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${minutes}:${secs.toString().padStart(2, '0')}`;
  }

  enhanceClipRecommendations(clips, transcription) {
    return clips.map(clip => {
      let actualStart, actualEnd, confidence;

      console.log(`Processing clip: ${clip.title_suggestion || 'Untitled'}`);
      console.log(`  start_index: ${clip.start_index}, end_index: ${clip.end_index}`);
      console.log(`  viral_content length: ${clip.viral_content?.length || 0}`);

      // Use viral_content text matching as primary method (most reliable)
      if (clip.viral_content) {
        const contentMatch = this.findViralContentTimestamps(transcription, clip.viral_content);
        if (contentMatch) {
          actualStart = contentMatch.start;
          actualEnd = contentMatch.end;
          confidence = contentMatch.confidence || 'medium';
          console.log(`  ✅ Content matching: ${actualStart}s - ${actualEnd}s (${confidence})`);
        } else {
          console.log(`  ❌ Content matching failed`);
        }
      }

      // Fallback to index-based extraction only if viral_content failed
      if (!actualStart && clip.start_index !== undefined && clip.end_index !== undefined && transcription.words) {
        try {
          const result = this.extractClipByIndices(transcription, clip.start_index, clip.end_index);
          actualStart = result.start;
          actualEnd = result.end;
          confidence = 'medium';
          console.log(`  ✅ Index-based extraction (fallback): ${actualStart}s - ${actualEnd}s`);
        } catch (error) {
          console.log(`  ❌ Index-based extraction failed: ${error.message}`);
        }
      }

      // Last resort fallback to start_phrase/end_phrase
      if (!actualStart && clip.start_phrase && clip.end_phrase) {
        const startMatch = transcription.words ?
          this.findWordTimestamp(transcription.words, clip.start_phrase) : null;
        const endMatch = transcription.words ?
          this.findWordTimestamp(transcription.words, clip.end_phrase) : null;

        if (startMatch && endMatch) {
          actualStart = startMatch.start;
          actualEnd = endMatch.end;
          confidence = 'low';
          console.log(`  ✅ Phrase matching (last resort): ${actualStart}s - ${actualEnd}s`);
        } else {
          console.log(`  ❌ Phrase matching failed`);
        }
      }

      if (!actualStart) {
        console.log(`  ❌ All extraction methods failed for clip: ${clip.title_suggestion || 'Untitled'}`);
      }

      return {
        ...clip,
        actual_start: actualStart,
        actual_end: actualEnd,
        confidence: confidence || 'failed'
      };
    }).filter(clip => {
      const isValid = clip.actual_start !== undefined && clip.actual_end !== undefined;
      if (!isValid) {
        console.log(`🚫 Filtered out invalid clip: ${clip.title_suggestion || 'Untitled'}`);
      }
      return isValid;
    });
  }

  extractClipByIndices(transcription, startIndex, endIndex) {
    if (!transcription.words || startIndex < 0 || endIndex >= transcription.words.length || startIndex > endIndex) {
      throw new Error(`Invalid indices: start=${startIndex}, end=${endIndex}, total words=${transcription.words?.length || 0}`);
    }

    const startWord = transcription.words[startIndex];
    const endWord = transcription.words[endIndex];

    return {
      start: startWord.start,
      end: endWord.end,
      extractedText: transcription.words
        .slice(startIndex, endIndex + 1)
        .map(w => w.word)
        .join(' ')
    };
  }

  findViralContentTimestamps(transcription, viralContent) {
    if (!viralContent || !transcription.words) {
      console.log(`  No viral content or words available`);
      return null;
    }

    console.log(`  Searching for viral content: "${viralContent.substring(0, 100)}..."`);

    // First, try exact phrase matching
    const exactMatch = this.findWordTimestamp(transcription.words, viralContent, false);
    if (exactMatch) {
      console.log(`  ✅ Exact match found`);
      return {
        start: exactMatch.start,
        end: exactMatch.end,
        confidence: 'high',
        matchType: 'exact'
      };
    }

    // If exact match fails, try progressive word matching with gap filling
    const progressiveMatch = this.findProgressiveMatch(transcription.words, viralContent);
    if (progressiveMatch) {
      console.log(`  ✅ Progressive match found (score: ${progressiveMatch.score})`);
      return progressiveMatch;
    }

    // Final fallback: fuzzy matching
    const fuzzyMatch = this.findWordTimestamp(transcription.words, viralContent, true);
    if (fuzzyMatch) {
      console.log(`  ✅ Fuzzy match found`);
      return {
        start: fuzzyMatch.start,
        end: fuzzyMatch.end,
        confidence: 'low',
        matchType: 'fuzzy'
      };
    }

    console.log(`  ❌ No matches found for viral content`);
    return null;
  }

  findProgressiveMatch(words, viralContent) {
    const contentWords = viralContent.toLowerCase()
      .replace(/[^\w\s]/g, ' ')
      .split(/\s+/)
      .filter(word => word.length > 0);

    if (contentWords.length === 0) return null;

    // Try to find sequences of words that match, allowing for some gaps
    let bestMatch = null;
    let bestScore = 0;

    for (let startIdx = 0; startIdx < words.length; startIdx++) {
      const match = this.findWordSequenceWithGaps(words, contentWords, startIdx);

      if (match && match.score > bestScore) {
        bestMatch = match;
        bestScore = match.score;
      }
    }

    // Only return matches with decent coverage
    if (bestMatch && bestScore >= 0.6) {
      return {
        start: bestMatch.start,
        end: bestMatch.end,
        confidence: bestScore >= 0.8 ? 'high' : 'medium',
        matchType: 'progressive',
        score: bestScore
      };
    }

    return null;
  }

  findWordSequenceWithGaps(words, contentWords, startIdx) {
    const maxGapSize = 3; // Allow up to 3 words between matches
    const maxSearchWindow = Math.min(contentWords.length * 5, 50); // Reasonable search window

    let matchedWords = 0;
    let contentWordIdx = 0;
    let currentIdx = startIdx;
    let firstMatchIdx = -1;
    let lastMatchIdx = -1;
    let consecutiveFailures = 0;

    while (contentWordIdx < contentWords.length &&
           currentIdx < words.length &&
           currentIdx < startIdx + maxSearchWindow) {

      const transcriptWord = words[currentIdx].word?.toLowerCase().trim();
      const contentWord = contentWords[contentWordIdx];

      // Check for word match (exact or partial)
      if (transcriptWord && (
          transcriptWord === contentWord ||
          transcriptWord.includes(contentWord) ||
          contentWord.includes(transcriptWord) ||
          this.fuzzyMatch(transcriptWord, contentWord, 0.8)
        )) {

        if (firstMatchIdx === -1) firstMatchIdx = currentIdx;
        lastMatchIdx = currentIdx;
        matchedWords++;
        contentWordIdx++;
        consecutiveFailures = 0;
      } else {
        consecutiveFailures++;
        // If we've failed to match too many consecutive words, give up
        if (consecutiveFailures > maxGapSize) {
          break;
        }
      }

      currentIdx++;
    }

    const score = matchedWords / contentWords.length;

    if (matchedWords >= Math.min(3, contentWords.length * 0.5) && firstMatchIdx !== -1) {
      return {
        start: words[firstMatchIdx].start,
        end: words[lastMatchIdx].end,
        score: score,
        matchedWords: matchedWords,
        totalWords: contentWords.length
      };
    }

    return null;
  }

  findWordTimestamp(words, searchText, approximate = false) {
    const searchWords = searchText.toLowerCase().split(' ');

    for (let i = 0; i <= words.length - searchWords.length; i++) {
      let match = true;

      for (let j = 0; j < searchWords.length; j++) {
        const wordText = words[i + j]?.word?.toLowerCase().trim();
        if (!wordText || (!wordText.includes(searchWords[j]) && (!approximate || !this.fuzzyMatch(wordText, searchWords[j])))) {
          match = false;
          break;
        }
      }

      if (match) {
        return {
          start: words[i].start,
          end: words[i + searchWords.length - 1].end,
          matchedWords: words.slice(i, i + searchWords.length)
        };
      }
    }

    return null;
  }

  fuzzyMatch(word1, word2, threshold = 0.7) {
    const longer = word1.length > word2.length ? word1 : word2;
    const shorter = word1.length > word2.length ? word2 : word1;

    if (longer.length === 0) return 1.0;

    const distance = this.levenshteinDistance(longer, shorter);
    return (longer.length - distance) / longer.length >= threshold;
  }

  levenshteinDistance(str1, str2) {
    const matrix = Array(str2.length + 1).fill().map(() => Array(str1.length + 1).fill(0));

    for (let i = 0; i <= str1.length; i++) matrix[0][i] = i;
    for (let j = 0; j <= str2.length; j++) matrix[j][0] = j;

    for (let j = 1; j <= str2.length; j++) {
      for (let i = 1; i <= str1.length; i++) {
        const cost = str1[i - 1] === str2[j - 1] ? 0 : 1;
        matrix[j][i] = Math.min(
          matrix[j][i - 1] + 1,
          matrix[j - 1][i] + 1,
          matrix[j - 1][i - 1] + cost
        );
      }
    }

    return matrix[str2.length][str1.length];
  }

  estimateTokenCount(transcription, videoMetadata) {
    // More accurate estimation: 1 token ≈ 3.5 characters for English text on average
    // Add overhead for prompt structure, variables, and formatting

    const transcriptText = this.formatTranscriptForAnalysis(transcription);
    const basePromptLength = 2500; // More accurate prompt template size including instructions
    const metadataLength = JSON.stringify(videoMetadata).length;

    const totalChars = basePromptLength + transcriptText.length + metadataLength;
    const estimatedTokens = Math.ceil(totalChars / 3.5); // More accurate estimate

    console.log(`Token estimation - Transcript chars: ${transcriptText.length}, Total chars: ${totalChars}, Estimated tokens: ${estimatedTokens}`);

    return estimatedTokens;
  }

  async analyzeSingleContent(transcription, videoMetadata) {
    const prompt = await this.buildAnalysisPrompt(transcription, videoMetadata);

    const completion = await this.openai.chat.completions.create({
      model: config.analysis.model,
      messages: [
        {
          role: 'user',
          content: prompt
        }
      ],
      temperature: 0.7,
      max_tokens: 2000
    });

    try {
      // Extract JSON from the response
      const responseText = completion.choices[0].message.content;
      console.log('Raw OpenAI response length:', responseText.length);

      const jsonMatch = responseText.match(/```json\s*([\s\S]*?)\s*```/);

      if (!jsonMatch) {
        console.error('No JSON block found in response. Raw response:', responseText.substring(0, 500));
        throw new Error('No JSON found in response');
      }

      const jsonString = jsonMatch[1];
      console.log('Extracted JSON length:', jsonString.length);

      const analysis = JSON.parse(jsonString);

      // Validate the analysis structure
      if (!analysis.clips || !Array.isArray(analysis.clips)) {
        throw new Error('Analysis missing clips array');
      }

      console.log(`Analysis parsed successfully: ${analysis.clips.length} clips found`);

      // Validate each clip has required fields
      analysis.clips.forEach((clip, index) => {
        if (!clip.viral_content && (!clip.start_phrase || !clip.end_phrase) && (clip.start_index === undefined || clip.end_index === undefined)) {
          console.warn(`Clip ${index + 1} missing extraction data:`, {
            has_viral_content: !!clip.viral_content,
            has_start_phrase: !!clip.start_phrase,
            has_end_phrase: !!clip.end_phrase,
            has_start_index: clip.start_index !== undefined,
            has_end_index: clip.end_index !== undefined
          });
        }
      });

      return analysis;
    } catch (error) {
      console.error('Failed to parse analysis response:', error.message);
      throw new Error(`Failed to parse analysis response: ${error.message}`);
    }
  }

  async analyzeContentInChunks(transcription, videoMetadata) {
    const clipCountConfig = PromptLoader.parseClipCount(config.analysis.clipCount);
    const targetClipsPerChunk = Math.max(2, Math.ceil(clipCountConfig.max / 3)); // Distribute clips across chunks

    // Calculate optimal chunk size based on transcript length and token limits
    const totalTokens = this.estimateTokenCount(transcription, videoMetadata);
    const chunkTokenLimit = 6000; // Conservative limit per chunk to stay under 10k with prompt overhead
    const numChunks = Math.ceil(totalTokens / chunkTokenLimit);

    console.log(`Splitting analysis into ${numChunks} chunks, targeting ${targetClipsPerChunk} clips per chunk`);

    // Split transcript into chunks based on duration
    const totalDuration = transcription.duration || Math.max(...transcription.segments.map(s => s.end));
    const chunkDuration = totalDuration / numChunks;
    const bufferTime = 30; // 30 second buffer between chunks for context

    const chunks = this.createTranscriptChunks(transcription, chunkDuration, bufferTime, numChunks);

    // Safety check: if no valid chunks were created, fall back to single analysis
    if (chunks.length === 0) {
      console.log(`⚠️  No valid chunks created, falling back to single analysis`);
      return await this.analyzeSingleContent(transcription, videoMetadata);
    }

    // Analyze each chunk
    const chunkAnalyses = [];
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      console.log(`Analyzing chunk ${chunk.chunkNumber}/${numChunks} (${i + 1}/${chunks.length} actual)...`);

      // Validate chunk has content before sending to OpenAI
      if (!chunk.text || chunk.text.trim().length === 0) {
        console.log(`  ⚠️  Skipping chunk ${chunk.chunkNumber} - no text content`);
        continue;
      }

      console.log(`  📄 Chunk text length: ${chunk.text.length} chars`);

      // Create modified video metadata for this chunk
      const chunkMetadata = {
        ...videoMetadata,
        title: `${videoMetadata.title} (Part ${chunk.chunkNumber}/${numChunks})`,
        duration: chunk.duration
      };

      // Override clip count for individual chunks
      const originalClipCount = config.analysis.clipCount;
      config.analysis.clipCount = targetClipsPerChunk.toString();

      try {
        const chunkAnalysis = await this.analyzeSingleContent(chunk, chunkMetadata);

        // Adjust timestamps back to original video timeline
        this.adjustChunkTimestamps(chunkAnalysis, chunk.startTime, transcription, chunk.wordIndexMap);
        chunkAnalyses.push(chunkAnalysis);

      } catch (error) {
        console.error(`❌ Failed to analyze chunk ${chunk.chunkNumber}:`, error.message);
        // Continue with other chunks instead of failing completely
      } finally {
        // Restore original clip count
        config.analysis.clipCount = originalClipCount;
      }

      // Small delay to avoid rate limiting
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    // Safety check: if no chunks were successfully analyzed, fall back to single analysis
    if (chunkAnalyses.length === 0) {
      console.log(`⚠️  No chunks were successfully analyzed, falling back to single analysis`);
      return await this.analyzeSingleContent(transcription, videoMetadata);
    }

    console.log(`Successfully analyzed ${chunkAnalyses.length}/${chunks.length} chunks`);

    // Combine and deduplicate results
    return this.combineChunkAnalyses(chunkAnalyses, clipCountConfig.max);
  }

  createTranscriptChunks(transcription, chunkDuration, bufferTime, numChunks) {
    const chunks = [];

    // Get the actual transcript duration to ensure final chunk covers everything
    const totalDuration = transcription.duration || Math.max(...transcription.segments.map(s => s.end));

    for (let i = 0; i < numChunks; i++) {
      // Calculate core chunk boundaries (non-overlapping)
      const coreStart = i * chunkDuration;
      let coreEnd;

      // For the final chunk, extend to the end of the transcript
      if (i === numChunks - 1) {
        coreEnd = totalDuration;
      } else {
        coreEnd = (i + 1) * chunkDuration;
      }

      // Add buffer for context (but don't overlap with other chunks' core content)
      const bufferStart = Math.max(0, coreStart - (i > 0 ? bufferTime : 0));
      const bufferEnd = i === numChunks - 1 ? totalDuration : Math.min(totalDuration, coreEnd + bufferTime);

      console.log(`Creating chunk ${i + 1}/${numChunks}: ${bufferStart}s - ${bufferEnd}s (core: ${coreStart}s - ${coreEnd}s)`);

      // Filter segments that fall within this time range (using buffer bounds for context)
      const chunkSegments = transcription.segments.filter(segment =>
        segment.start >= bufferStart && segment.start <= bufferEnd
      );

      // Filter words that fall within this time range (using buffer bounds for context)
      const chunkWords = transcription.words ?
        transcription.words.filter(word => word.start >= bufferStart && word.start <= bufferEnd) : [];

      console.log(`  Segments: ${chunkSegments.length}, Words: ${chunkWords.length}`);

      // Skip empty chunks
      if (chunkSegments.length === 0 && chunkWords.length === 0) {
        console.log(`  ⚠️  Skipping empty chunk ${i + 1}`);
        continue;
      }

      // Adjust timestamps to be relative to chunk start (but preserve for later adjustment)
      const adjustedSegments = chunkSegments.map(segment => ({
        ...segment,
        originalStart: segment.start,
        originalEnd: segment.end,
        start: segment.start - bufferStart,
        end: segment.end - bufferStart
      }));

      // Create mapping between chunk word indices and original word indices
      const wordIndexMap = new Map(); // chunk index -> original index
      const adjustedWords = chunkWords.map((word, chunkIndex) => {
        // Find this word's index in the original transcript
        const originalIndex = transcription.words.findIndex(originalWord =>
          originalWord.start === word.start && originalWord.end === word.end && originalWord.word === word.word
        );

        if (originalIndex !== -1) {
          wordIndexMap.set(chunkIndex, originalIndex);
        }

        return {
          ...word,
          originalStart: word.start,
          originalEnd: word.end,
          originalIndex: originalIndex, // Store original index in the word itself too
          start: word.start - bufferStart,
          end: word.end - bufferStart
        };
      });

      const chunkText = chunkSegments.map(s => s.text).join(' ').trim();

      chunks.push({
        segments: adjustedSegments,
        words: adjustedWords,
        wordIndexMap: wordIndexMap, // Mapping from chunk indices to original indices
        text: chunkText,
        duration: bufferEnd - bufferStart,
        startTime: bufferStart, // Use buffer start for content extraction
        endTime: bufferEnd,     // Use buffer end for content extraction
        coreStart: coreStart,   // Track core boundaries for reference
        coreEnd: coreEnd,
        chunkNumber: i + 1 // For logging
      });

      console.log(`  ✅ Chunk ${i + 1} created with ${chunkText.length} characters`);
      console.log(`  📊 Index mapping: ${wordIndexMap.size} words mapped (sample: 0->${wordIndexMap.get(0) || 'N/A'}, ${Math.floor(wordIndexMap.size/2)}->${wordIndexMap.get(Math.floor(wordIndexMap.size/2)) || 'N/A'})`);
    }

    console.log(`Created ${chunks.length} non-empty chunks (from ${numChunks} planned)`);
    return chunks;
  }

  adjustChunkTimestamps(chunkAnalysis, chunkStartTime, originalTranscription, wordIndexMap = null) {
    // Adjust clip timestamps back to original video timeline
    if (chunkAnalysis.clips) {
      chunkAnalysis.clips.forEach(clip => {
        console.log(`Adjusting chunk clip: ${clip.title_suggestion || 'Untitled'}`);

        // Try to map chunk indices back to original transcript indices
        if (clip.start_index !== undefined && clip.end_index !== undefined && wordIndexMap) {
          const originalStartIndex = wordIndexMap.get(clip.start_index);
          const originalEndIndex = wordIndexMap.get(clip.end_index);

          if (originalStartIndex !== undefined && originalEndIndex !== undefined) {
            clip.start_index = originalStartIndex;
            clip.end_index = originalEndIndex;
            console.log(`  ✅ Mapped chunk indices to original indices: ${originalStartIndex}-${originalEndIndex}`);
          } else {
            console.log(`  ⚠️  Failed to map chunk indices (${clip.start_index}-${clip.end_index}) to original transcript`);
            delete clip.start_index;
            delete clip.end_index;
          }
        } else if (clip.start_index !== undefined || clip.end_index !== undefined) {
          console.log(`  ⚠️  Removing chunk indices (${clip.start_index}-${clip.end_index}) - no index mapping available`);
          delete clip.start_index;
          delete clip.end_index;
        }

        // Find the viral content in the original transcript
        let contentMatch = null;

        if (clip.viral_content) {
          contentMatch = this.findViralContentTimestamps(originalTranscription, clip.viral_content);
          if (contentMatch) {
            console.log(`  ✅ Content matched in original transcript: ${contentMatch.start}s - ${contentMatch.end}s`);
          }
        }

        // Fallback to start_phrase/end_phrase if viral_content doesn't work
        if (!contentMatch && clip.start_phrase && clip.end_phrase) {
          const startMatch = originalTranscription.words ?
            this.findWordTimestamp(originalTranscription.words, clip.start_phrase) : null;
          const endMatch = originalTranscription.words ?
            this.findWordTimestamp(originalTranscription.words, clip.end_phrase) : null;

          if (startMatch && endMatch) {
            contentMatch = {
              start: startMatch.start,
              end: endMatch.end
            };
            console.log(`  ✅ Phrase matched in original transcript: ${contentMatch.start}s - ${contentMatch.end}s`);
          }
        }

        // If we found matches in original transcript, use those; otherwise fall back to adjusted estimates
        if (contentMatch) {
          clip.estimated_start = contentMatch.start;
          clip.estimated_end = contentMatch.end;
        } else {
          console.log(`  ⚠️  No content match found, using time-adjusted fallback`);
          // Fallback: adjust any existing estimates by chunk start time
          if (clip.estimated_start !== undefined) {
            clip.estimated_start += chunkStartTime;
          }
          if (clip.estimated_end !== undefined) {
            clip.estimated_end += chunkStartTime;
          }
        }
      });
    }
  }

  combineChunkAnalyses(chunkAnalyses, maxClips) {
    if (chunkAnalyses.length === 0) {
      return { clips: [], overall_score: 0, content_type: 'unknown', mood: 'unknown' };
    }

    // Combine all clips from all chunks
    const allClips = chunkAnalyses.flatMap(analysis => analysis.clips || []);

    // Sort by viral score (descending)
    allClips.sort((a, b) => (b.viral_score || 0) - (a.viral_score || 0));

    // Remove duplicates based on similar content/timing
    const uniqueClips = this.deduplicateClips(allClips);

    // Take the best clips up to maxClips
    const bestClips = uniqueClips.slice(0, maxClips);

    // Calculate overall metrics
    const overallScore = Math.round(
      chunkAnalyses.reduce((sum, analysis) => sum + (analysis.overall_score || 0), 0) / chunkAnalyses.length
    );

    // Use the most common content type and mood
    const contentTypes = chunkAnalyses.map(a => a.content_type).filter(Boolean);
    const moods = chunkAnalyses.map(a => a.mood).filter(Boolean);

    const contentType = this.getMostFrequent(contentTypes) || 'mixed';
    const mood = this.getMostFrequent(moods) || 'mixed';

    return {
      clips: bestClips,
      overall_score: overallScore,
      content_type: contentType,
      mood: mood
    };
  }

  deduplicateClips(clips) {
    const unique = [];

    for (const clip of clips) {
      const isDuplicate = unique.some(existingClip => {
        // Check for significant overlap in time
        const timeOverlap = this.calculateTimeOverlap(
          clip.estimated_start, clip.estimated_end,
          existingClip.estimated_start, existingClip.estimated_end
        );

        // Check for similar content - prefer viral_content, fallback to start/end phrases
        const clipContent = clip.viral_content || (clip.start_phrase + ' ' + clip.end_phrase);
        const existingContent = existingClip.viral_content || (existingClip.start_phrase + ' ' + existingClip.end_phrase);

        const contentSimilarity = this.calculateContentSimilarity(clipContent, existingContent);

        return timeOverlap > 0.5 || contentSimilarity > 0.8;
      });

      if (!isDuplicate) {
        unique.push(clip);
      }
    }

    return unique;
  }

  calculateTimeOverlap(start1, end1, start2, end2) {
    if (!start1 || !end1 || !start2 || !end2) return 0;

    const overlapStart = Math.max(start1, start2);
    const overlapEnd = Math.min(end1, end2);
    const overlapDuration = Math.max(0, overlapEnd - overlapStart);

    const duration1 = end1 - start1;
    const duration2 = end2 - start2;
    const minDuration = Math.min(duration1, duration2);

    return minDuration > 0 ? overlapDuration / minDuration : 0;
  }

  calculateContentSimilarity(text1, text2) {
    const words1 = text1.toLowerCase().split(/\s+/);
    const words2 = text2.toLowerCase().split(/\s+/);

    const commonWords = words1.filter(word => words2.includes(word));
    const totalWords = Math.max(words1.length, words2.length);

    return totalWords > 0 ? commonWords.length / totalWords : 0;
  }

  getMostFrequent(array) {
    if (array.length === 0) return null;

    const frequency = {};
    for (const item of array) {
      frequency[item] = (frequency[item] || 0) + 1;
    }

    return Object.keys(frequency).reduce((a, b) => frequency[a] > frequency[b] ? a : b);
  }
}