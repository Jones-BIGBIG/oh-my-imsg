#!/usr/bin/osascript
--
-- iMessage Remote Control - AppleScript Helper
-- Used for reading and sending iMessage messages
-- Requires: Full Disk Access for Terminal/OpenCode
--

use AppleScript version "2.5"
use scripting additions

-- Get latest messages from a specific chat
on getLatestMessages(chatName, maxCount)
    tell application "Messages"
        set output to ""
        
        try
            set targetChat to chat chatName
        on error
            -- If no specific chat, get most recent
            try
                set targetChat to item 1 of chats
            on error
                return ""
            end try
        end try
        
        set messageList to messages of targetChat
        set messageCount to count of messageList
        
        -- Calculate start index
        set startIndex to 1
        if messageCount > maxCount then
            set startIndex to messageCount - maxCount + 1
        end if
        
        repeat with i from startIndex to messageCount
            set msg to item i of messageList
            set msgId to id of msg
            set msgSender to sender of msg
            set msgContent to text of msg
            set msgDate to date of msg
            set msgRead to read status of msg
            
            -- Format: ID|||SENDER|||CONTENT|||TIMESTAMP|||READ
            set output to output & msgId & "|||" & msgSender & "|||" & msgContent & "|||" & (msgDate as string) & "|||" & msgRead & "\n"
        end repeat
        
        return output
    end tell
end getLatestMessages

-- Send a message to a specific recipient
on sendMessage(recipientAddress, messageContent)
    tell application "Messages"
        try
            set targetService to 1st service whose service type = iMessage
            set targetBuddy to buddy recipientAddress of targetService
            send messageContent to targetBuddy
            return "success"
        on error errMsg
            return "error: " & errMsg
        end try
    end tell
end sendMessage

-- Get all chats
on listChats()
    tell application "Messages"
        set output to ""
        set chatList to chats
        
        repeat with c in chatList
            set chatName to name of c
            set participantList to participants of c
            set participantNames to ""
            
            repeat with p in participantList
                set participantNames to participantNames & (name of p) & ", "
            end repeat
            
            set output to output & chatName & "|||" & participantNames & "\n"
        end repeat
        
        return output
    end tell
end listChats

-- Check if Messages app is running
on checkMessagesRunning()
    tell application "System Events"
        return exists process "Messages"
    end tell
end checkMessagesRunning

-- Launch Messages if not running
on ensureMessagesRunning()
    if not checkMessagesRunning() then
        tell application "Messages"
            launch
            delay 2
        end tell
    end if
end ensureMessagesRunning

-- Handle command line arguments
on run argv
    set command to item 1 of argv
    
    if command is "get" then
        set maxCount to 10
        if (count of argv) > 1 then
            set maxCount to (item 2 of argv) as number
        end if
        
        ensureMessagesRunning()
        return getLatestMessages("", maxCount)
        
    else if command is "send" then
        set recipient to item 2 of argv
        set content to item 3 of argv
        
        ensureMessagesRunning()
        return sendMessage(recipient, content)
        
    else if command is "list" then
        ensureMessagesRunning()
        return listChats()
        
    else if command is "check" then
        return checkMessagesRunning() as string
        
    else
        return "Unknown command. Usage: get|send|list|check"
    end if
end run
