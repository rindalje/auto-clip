# Content Analysis Prompt  
**Model: {{model}}**  

Analyze this video transcript and identify viral-worthy clips. Clips need to be a minimum 20 seconds in length, and they should never leave a viewer needing more context. Aka, clips should never end abruptly. They should always have an overarching point they are trying to convey.  

## VIDEO METADATA:  
Title: {{title}}  
Duration: {{duration}} seconds  
Uploader: {{uploader}}  

## TRANSCRIPT WITH TIMESTAMPS:  
{{transcript}}  

## VIRAL SCORE GUIDANCE:  
Rate each clip's viral potential (1-10):  
- **1-3**: Low engagement, filler content  
- **4-6**: Moderate interest, niche appeal  
- **7-8**: High viral potential, very shareable  
- **9-10**: Explosive viral content, strong likelihood to trend  

## INSTRUCTIONS:  

**IMPORTANT: Generate exactly {{clipCount}} clips total.** If there aren’t enough strong moments, lower the scores but still provide {{clipCount}} clips.  

Focus on **general-purpose viral moments**. Clips should capture:  
- **Bold or shocking statements** that stand out.  
- **Memorable one-liners or punchlines** that could be shared on social media.  
- **Tense, dramatic, or emotional exchanges.**  
- **Unexpected or funny moments** that break the norm.  
- **Unique insights or “aha” moments** that make viewers stop and think.  
- **Capture the entire remark** — the clip should feel self-contained and satisfying.  

## CLIP EXTRACTION INSTRUCTIONS:  

- Use the **indexed transcript** to find clip boundaries.  
- Find the **start_index**: the word index where your desired clip begins.  
- Find the **end_index**: the word index where your desired clip ends.  
- Indices should cover complete sentences/thoughts (never cut mid-sentence).  
- Verify by checking the numbered words in the indexed transcript.  
- Example: If you want to clip “That’s when everything changed,” find those exact words and use their index numbers.  

Return a JSON response with this exact structure:  

```json
{
  "overall_score": "<1-10 rating of viral potential>",
  "content_type": "<bold_statement|heated_exchange|funny_moment|unexpected_moment|emotional_point|other>",
  "mood": "<funny|serious|controversial|tense|emotional|inspirational>",
  "clips": [
    {
      "start_index": "<word index number where clip should begin>",
      "end_index": "<word index number where clip should end>",
      "viral_content": "<exact text from transcript that should be clipped>",
      "viral_score": "<1-10 rating>",
      "duration_estimate": "<seconds>",
      "title_suggestion": "<clickable, viral-focused title, FOCUS ON THE TITLE OF THE VIDEO, NOT JUST THE VIRAL_CONTENT. KEEP 1-2 sentences. FOCUS ON MACRO TRENDS/NAMES UNLESS THE PERSON/TREND IS INCREDIBLY REMARKABLE, LIKE DONALD TRUMP>",
      "description": "<why this clip is viral-worthy (funny, shocking, emotional, memorable)>",
      "best_platform": "<youtube|tiktok|instagram|twitter>",
      "tags": ["viral", "clips", "trending", "funny", "dramatic"]
    }
  ]
}